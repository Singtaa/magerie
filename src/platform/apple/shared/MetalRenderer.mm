#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <CoreText/CoreText.h>
#import <CoreGraphics/CoreGraphics.h>
#include "path/PathTessellator.h"
#include "platform/apple/shared/PenLatency.h"
#include "canvas/DabTileBins.h"
#include "renderer/ReadbackStagingPool.h"
#include "renderer/CropRect.h"
#include "runtime/TestConfig.h"
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>
#include <atomic>
#include <mutex>

namespace magerie {

// Async readback store (#766)
// Staging memory is shared-storage MTLBuffers, pooled (ReadbackStagingPool.h:
// the policy is the D3D11 renderer's too). A Ready view owns a lease that
// hands its buffer back to the pool when the last copy drops, on whatever
// thread that is (the PNG worker, usually).
namespace {
// A buffer has one side: its shape is its byte size, a power of two (64 KB
// floor) so patches of similar size share buffers.
struct ReadbackPool {
    ReadbackStagingPool<id<MTLBuffer>> pool;

    static ReadbackStagingPool<id<MTLBuffer>>::Item Wrap(id<MTLBuffer> b) {
        ReadbackStagingPool<id<MTLBuffer>>::Item it;
        it.res = b;
        it.shape = { (size_t)b.length, 1, 0 };
        it.bytes = (size_t)b.length;
        return it;
    }
    id<MTLBuffer> Acquire(id<MTLDevice> device, size_t size, bool* reused = nullptr) {
        const size_t want = ReadbackStagingBucket(size, size_t(64) << 10);
        ReadbackStagingPool<id<MTLBuffer>>::Item it;
        if (reused) *reused = false;
        if (pool.TakeIdle({ want, 1, 0 }, want, it)) {
            if (reused) *reused = true;
            return it.res;
        }
        id<MTLBuffer> b = [device newBufferWithLength:want options:MTLResourceStorageModeShared];
        if (b) ReadbackStagingPool<id<MTLBuffer>>::NoteCreated();
        return b;
    }
    void Return(id<MTLBuffer> b) {
        if (b) pool.Return(Wrap(b));
    }
};

struct ReadbackLease {
    std::shared_ptr<ReadbackPool> pool;
    id<MTLBuffer> buffer;
    ~ReadbackLease() { if (pool) pool->Return(buffer); }
};

// MAGERIE_ENCODE_DIAG=1 (the recorder's switch): BeginReadback's main-thread
// cost, one line per call with the pool's running counts (#1141), as the
// D3D11 renderer prints.
bool ReadbackDiagEnabled() {
    static const bool on = [] {
        const char* v = std::getenv("MAGERIE_ENCODE_DIAG");
        return v && v[0] && v[0] != '0';
    }();
    return on;
}
double ReadbackDiagMs() {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

} // namespace

// Declared in MetalRendererInternal.h (the split ops call it too).
void GenerateMipmaps(id<MTLBlitCommandEncoder> blit, id<MTLTexture> texture) {
    if (texture.mipmapLevelCount > 1) [blit generateMipmapsForTexture:texture];
}

struct MetalRenderer::ReadbackStore {
    struct Live {
        id<MTLBuffer> buffer;
        id<MTLCommandBuffer> cmd;
        std::shared_ptr<std::atomic<int>> state;   // 0 pending, 1 done, 2 failed
        size_t rowBytes = 0;
        int width = 0, height = 0;
        IRenderer::ReadbackFormat format = IRenderer::ReadbackFormat::RGBA8;
    };
    std::shared_ptr<ReadbackPool> pool = std::make_shared<ReadbackPool>();
    std::unordered_map<uint64_t, Live> live;
    uint64_t next = 1;
};

MetalRenderer::MetalRenderer(void* device, void* metalView) {
    _device = device;
    // MTL_DEBUG_LAYER=1 hands us Metal's validating device. Each layer wraps
    // the next through baseObject: MTLDebugDevice is API validation,
    // MTLGPUDebugDevice shader validation, then the GPU's own device. Say
    // which layers are on: test.sh --metal-debug / --shader-validation want
    // this line from every test process, so a run knows it got them (#934).
    if (const char* v = getenv("MTL_DEBUG_LAYER"); v && strcmp(v, "0") != 0) {
        bool api = false, shader = false;
        NSMutableArray<NSString*>* chain = [NSMutableArray array];
        SEL base = NSSelectorFromString(@"baseObject");
        id d = (__bridge id)device;
        for (int i = 0; d && i < 4; ++i) {
            NSString* cls = NSStringFromClass([d class]);
            [chain addObject:cls];
            if ([cls hasPrefix:@"MTLDebug"]) api = true;
            if ([cls hasPrefix:@"MTLGPUDebug"]) shader = true;
            if (![d respondsToSelector:base]) break;
            d = [d valueForKey:@"baseObject"];
        }
        fprintf(stderr, "[metal-debug] Metal validation api=%s shader=%s (%s)\n", api ? "on" : "off",
                shader ? "on" : "off", [chain componentsJoinedByString:@" > "].UTF8String);
    }
    _msaaTexture = nullptr;
    _stencilTexture = nullptr;
    _readbackTexture = nullptr;
    _stencilPipelineState = nullptr;
    _depthStencilStateWrite = nullptr;
    _depthStencilStateTest = nullptr;
    _depthStencilStateNone = nullptr;
    _noiseComputePipeline = nullptr;
    _gradientComputePipeline = nullptr;
    _blendComputePipeline = nullptr;
    _blendRegionComputePipeline = nullptr;
    _blendMaskedRegionComputePipeline = nullptr;
    _compositeLayersComputePipeline = nullptr;
    _blitTextureComputePipeline = nullptr;
    _blitTextureMaskedComputePipeline = nullptr;
    _blitTextureAffineComputePipeline = nullptr;
    _blurComputePipeline = nullptr;
    _sharpenComputePipeline = nullptr;
    _colorAdjustComputePipeline = nullptr;
    _transformComputePipeline = nullptr;
    _levelsComputePipeline = nullptr;
    _maskComputePipeline = nullptr;
    _compositeComputePipeline = nullptr;
    _sdfShapeComputePipeline = nullptr;
    _brushSmudgeComputePipeline = nullptr;
    _brushStampWetComputePipeline = nullptr;
    _brushCloneComputePipeline = nullptr;
    _brushHealComputePipeline = nullptr;
    _poissonHealStepComputePipeline = nullptr;
    _wetEdgesComputePipeline = nullptr;
    _burntEdgesComputePipeline = nullptr;
    _floodFillRandomGrayscaleComputePipeline = nullptr;
    _scatterComputePipeline = nullptr;
    _scatterAngleComputePipeline = nullptr;
    _scatterBoundsComputePipeline = nullptr;
    _scatterPlaceComputePipeline = nullptr;
    _particlesComputePipeline = nullptr;
    _bufferPool = std::make_unique<MetalBufferPool>(_device);
    _kernels = std::make_unique<MetalKernels>();
    // Reserve typical scene depth up-front so the hot render path never reallocates.
    _clipStack.reserve(64);
    _transformStack.reserve(64);
    _transformOriginStack.reserve(64);
    _opacityStack.reserve(64);
    _roundedClipStack.reserve(32);
    _compositingStack.reserve(16);
    id<MTLDevice> mtlDevice = (__bridge id<MTLDevice>)device;

    // Query best supported MSAA sample count
    _actualSampleCount = 1;
    for (int count : {8, 4, 2}) {
        if ([mtlDevice supportsTextureSampleCount:count]) {
            _actualSampleCount = count;
            break;
        }
    }
    _msaaSampleCount = _actualSampleCount;

    // The metal layer from the view. No view: a headless renderer
    // (docs/design/headless.md), whose frames draw into a texture it owns.
    NSView* view = (__bridge NSView*)metalView;
    _metalLayer = view ? (__bridge void*)((CAMetalLayer*)view.layer) : nullptr;
    _currentDrawable = nullptr;
    if (_metalLayer && g_testConfig.testMode) _drawableTexturesForTests = (__bridge_retained void*)[NSHashTable weakObjectsHashTable];

    // Create triple-buffering semaphore (allow up to 3 frames in flight)
    _frameSemaphore = (__bridge_retained void*)dispatch_semaphore_create(3);

    // Create command queue
    _commandQueue = (__bridge_retained void*)[mtlDevice newCommandQueue];

    // Load shader library
    NSError* error = nil;
    NSString* libraryPath = [[NSBundle mainBundle] pathForResource:@"default" ofType:@"metallib"];
    id<MTLLibrary> library = nil;

    if (libraryPath) {
        library = [mtlDevice newLibraryWithFile:libraryPath error:&error];
    }

    if (!library) {
        // Fallback: compile from source
        NSString* shaderSource = @R"(
            #include <metal_stdlib>
            using namespace metal;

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

            vertex VertexOut vertexShader(VertexIn in [[stage_in]],
                                          constant Uniforms& uniforms [[buffer(1)]]) {
                VertexOut out;
                float2 pixelPos = in.position;
                float2 clipPos = (pixelPos / uniforms.viewportSize) * 2.0 - 1.0;
                clipPos.y = -clipPos.y;
                out.position = float4(clipPos, 0.0, 1.0);
                out.color = in.color;
                return out;
            }

            // SDF-based rounded clip support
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

            fragment float4 fragmentShader(VertexOut in [[stage_in]],
                                            constant ClipUniforms& clipData [[buffer(2)]]) {
                float4 color = in.color;
                if (clipData.clipCount > 0) {
                    color.a *= computeClipAlpha(in.position.xy, clipData);
                }
                return color;
            }
        )";

        library = [mtlDevice newLibraryWithSource:shaderSource options:nil error:&error];
    }

    if (!library) {
        NSLog(@"Failed to create Metal library: %@", error);
        return;
    }

    id<MTLFunction> vertexFunction = [library newFunctionWithName:@"vertexShader"];
    id<MTLFunction> fragmentFunction = [library newFunctionWithName:@"fragmentShader"];

    // Create vertex descriptor
    MTLVertexDescriptor* vertexDescriptor = [[MTLVertexDescriptor alloc] init];

    // Position
    vertexDescriptor.attributes[0].format = MTLVertexFormatFloat2;
    vertexDescriptor.attributes[0].offset = 0;
    vertexDescriptor.attributes[0].bufferIndex = 0;

    // Color
    vertexDescriptor.attributes[1].format = MTLVertexFormatFloat4;
    vertexDescriptor.attributes[1].offset = sizeof(float) * 2;
    vertexDescriptor.attributes[1].bufferIndex = 0;

    // Layout
    vertexDescriptor.layouts[0].stride = sizeof(Vertex);
    vertexDescriptor.layouts[0].stepFunction = MTLVertexStepFunctionPerVertex;

    // Create render pipeline
    MTLRenderPipelineDescriptor* pipelineDesc = [[MTLRenderPipelineDescriptor alloc] init];
    pipelineDesc.vertexFunction = vertexFunction;
    pipelineDesc.fragmentFunction = fragmentFunction;
    pipelineDesc.vertexDescriptor = vertexDescriptor;
    pipelineDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    pipelineDesc.sampleCount = _actualSampleCount;

    // Enable blending
    pipelineDesc.colorAttachments[0].blendingEnabled = YES;
    pipelineDesc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorSourceAlpha;
    pipelineDesc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    pipelineDesc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
    pipelineDesc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    _pipelineState = (__bridge_retained void*)[mtlDevice newRenderPipelineStateWithDescriptor:pipelineDesc error:&error];
    TrackSampleCountedPipeline((__bridge void*)pipelineDesc, &_pipelineState);

    if (!_pipelineState) {
        NSLog(@"Failed to create pipeline state: %@", error);
    }

    // Create SDF rounded rect pipeline for anti-aliased shapes
    NSString* sdfShaderSource = @R"(
        #include <metal_stdlib>
        using namespace metal;

        struct SDFVertexIn {
            float2 position [[attribute(0)]];
            float4 color [[attribute(1)]];
            float4 rectBounds [[attribute(2)]];  // x, y, width, height (untransformed)
            float4 shapeParams [[attribute(3)]]; // cornerRadiusTL, borderWidth, blurRadius, renderMode
            float4 invTransform [[attribute(4)]]; // inverse 2x2 matrix: m00, m01, m10, m11
            float4 transformCenter [[attribute(5)]]; // centerX, centerY, cornerRadiusTR, cornerRadiusBR
            float4 extraParams [[attribute(6)]]; // cornerRadiusBL, pad, pad, pad
        };

        struct SDFVertexOut {
            float4 position [[position]];
            float4 color;
            float4 rectBounds;
            float4 shapeParams;
            float4 invTransform;
            float2 transformCenter;
            float2 pixelPos;
            float4 cornerRadii; // TL, TR, BR, BL
            float3 insetParams; // offsetX, offsetY, spread (for inset shadows)
        };

        struct Uniforms {
            float2 viewportSize;
        };

        vertex SDFVertexOut sdfVertexShader(SDFVertexIn in [[stage_in]],
                                             constant Uniforms& uniforms [[buffer(1)]]) {
            SDFVertexOut out;
            float2 pixelPos = in.position;
            float2 clipPos = (pixelPos / uniforms.viewportSize) * 2.0 - 1.0;
            clipPos.y = -clipPos.y;
            out.position = float4(clipPos, 0.0, 1.0);
            out.color = in.color;
            out.rectBounds = in.rectBounds;
            out.shapeParams = in.shapeParams;
            out.invTransform = in.invTransform;
            out.transformCenter = in.transformCenter.xy;
            out.pixelPos = pixelPos;
            // Assemble per-corner radii: {TL, TR, BR, BL}
            out.cornerRadii = float4(in.shapeParams.x, in.transformCenter.z, in.transformCenter.w, in.extraParams.x);
            // Pass inset shadow params: offsetX, offsetY, spread
            out.insetParams = float3(in.extraParams.y, in.extraParams.z, in.extraParams.w);
            return out;
        }

        // SDF for a rounded rectangle with per-corner radii
        // r = {TL, TR, BR, BL}, p and center in y-down coordinate system
        float sdRoundedBox(float2 p, float2 center, float2 halfSize, float4 r) {
            float2 q = p - center;
            // Select right (TR,BR) or left (TL,BL) corner pair based on x position
            r.xy = (q.x > 0.0) ? r.yz : float2(r.x, r.w);
            // Select top or bottom corner from pair (y-down: q.y < 0 = top)
            r.x  = (q.y < 0.0) ? r.x : r.y;
            float2 d = abs(q) - halfSize + r.x;
            return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)) - r.x;
        }

        // SDF-based rounded clip support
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

        fragment float4 sdfFragmentShader(SDFVertexOut in [[stage_in]],
                                           constant ClipUniforms& clipData [[buffer(2)]]) {
            float2 rectPos = in.rectBounds.xy;
            float2 rectSize = in.rectBounds.zw;
            float2 rectCenter = rectPos + rectSize * 0.5;
            float2 halfSize = rectSize * 0.5;
            float borderWidth = in.shapeParams.y;
            float blurRadius = in.shapeParams.z;
            float renderMode = in.shapeParams.w;

            // Apply inverse transform to pixel position to get local coordinates
            // This transforms the coordinate system instead of the shape
            float2 transformCenter = in.transformCenter;
            float2 localPos = in.pixelPos - transformCenter;

            // Apply inverse 2x2 matrix (undo rotation/scale)
            float2 rotatedPos;
            rotatedPos.x = in.invTransform.x * localPos.x + in.invTransform.y * localPos.y;
            rotatedPos.y = in.invTransform.z * localPos.x + in.invTransform.w * localPos.y;

            // Translate to original rect center (not transformed center)
            float2 transformedPos = rotatedPos + rectCenter;

            float dist = sdRoundedBox(transformedPos, rectCenter, halfSize, in.cornerRadii);

            float alpha;

            if (renderMode > 1.5) {
                // Inset shadow: visible inside element, outside offset shadow shape
                float insetOffsetX = in.insetParams.x;
                float insetOffsetY = in.insetParams.y;
                float insetSpread = in.insetParams.z;
                // Element shape (clip to inside)
                float elementDist = dist;
                // Shadow shape: offset and shrunk by spread
                float2 shadowCenter = rectCenter + float2(insetOffsetX, insetOffsetY);
                float2 shadowHalfSize = max(halfSize - insetSpread, float2(0.0));
                float shadowDist = sdRoundedBox(transformedPos, shadowCenter, shadowHalfSize, in.cornerRadii);
                float aa = max(blurRadius, 1.0);
                // Inside element * outside shadow shape
                alpha = smoothstep(0.0, -1.0, elementDist) * smoothstep(-aa, aa, shadowDist);
            } else if (renderMode > 0.5) {
                // Glow mode: render only OUTSIDE the shape, fading outward
                float glowFalloff = 1.0 - smoothstep(0.0, blurRadius, dist);
                float insideMask = smoothstep(-1.0, 0.0, dist);
                alpha = glowFalloff * insideMask;
            } else if (borderWidth > 0.0) {
                // Stroke mode: render border only. AA half-width comes from
                // the screen-space derivative of the SDF (~= local units per
                // device pixel), NOT a fixed 1.0 in local units: dist is in
                // pre-transform local space, so under board zoom a fixed
                // feather scales with the zoom and the two smoothsteps of a
                // hairline border overlap - the band capped at ~48% alpha
                // smeared over ~3px, leaking the backdrop through borders
                // and seaming against abutting quads (crop-overlay bright
                // lines, resize-handle gap).
                float aa = max(blurRadius, fwidth(dist) * 0.5);
                float innerDist = dist + borderWidth;
                alpha = smoothstep(aa, -aa, dist) * smoothstep(-aa, aa, innerDist);
            } else if (blurRadius > 1.0) {
                // Shadow mode: soft filled shape
                float aa = blurRadius;
                alpha = smoothstep(aa, -aa, dist);
            } else {
                // Fill mode: solid shape, ~1 device px anti-aliasing (see
                // stroke-mode comment for why fwidth, not a fixed 1.0)
                float aa = fwidth(dist) * 0.5;
                alpha = smoothstep(aa, -aa, dist);
            }

            if (clipData.clipCount > 0) {
                alpha *= computeClipAlpha(in.pixelPos, clipData);
            }

            return float4(in.color.rgb, in.color.a * alpha);
        }
    )";

    id<MTLLibrary> sdfLibrary = [mtlDevice newLibraryWithSource:sdfShaderSource options:nil error:&error];
    if (!sdfLibrary) {
        NSLog(@"Failed to create SDF shader library: %@", error);
    } else {
        id<MTLFunction> sdfVertexFunc = [sdfLibrary newFunctionWithName:@"sdfVertexShader"];
        id<MTLFunction> sdfFragmentFunc = [sdfLibrary newFunctionWithName:@"sdfFragmentShader"];

        MTLVertexDescriptor* sdfVertexDesc = [[MTLVertexDescriptor alloc] init];
        // Position
        sdfVertexDesc.attributes[0].format = MTLVertexFormatFloat2;
        sdfVertexDesc.attributes[0].offset = offsetof(SDFVertex, x);
        sdfVertexDesc.attributes[0].bufferIndex = 0;
        // Color
        sdfVertexDesc.attributes[1].format = MTLVertexFormatFloat4;
        sdfVertexDesc.attributes[1].offset = offsetof(SDFVertex, r);
        sdfVertexDesc.attributes[1].bufferIndex = 0;
        // RectBounds
        sdfVertexDesc.attributes[2].format = MTLVertexFormatFloat4;
        sdfVertexDesc.attributes[2].offset = offsetof(SDFVertex, rectX);
        sdfVertexDesc.attributes[2].bufferIndex = 0;
        // ShapeParams (cornerRadiusTL, borderWidth, blurRadius, renderMode)
        sdfVertexDesc.attributes[3].format = MTLVertexFormatFloat4;
        sdfVertexDesc.attributes[3].offset = offsetof(SDFVertex, cornerRadiusTL);
        sdfVertexDesc.attributes[3].bufferIndex = 0;
        // InvTransform (inverse 2x2 matrix)
        sdfVertexDesc.attributes[4].format = MTLVertexFormatFloat4;
        sdfVertexDesc.attributes[4].offset = offsetof(SDFVertex, invM00);
        sdfVertexDesc.attributes[4].bufferIndex = 0;
        // TransformCenter (centerX, centerY, cornerRadiusTR, cornerRadiusBR)
        sdfVertexDesc.attributes[5].format = MTLVertexFormatFloat4;
        sdfVertexDesc.attributes[5].offset = offsetof(SDFVertex, centerX);
        sdfVertexDesc.attributes[5].bufferIndex = 0;
        // ExtraParams (cornerRadiusBL, pad, pad, pad)
        sdfVertexDesc.attributes[6].format = MTLVertexFormatFloat4;
        sdfVertexDesc.attributes[6].offset = offsetof(SDFVertex, cornerRadiusBL);
        sdfVertexDesc.attributes[6].bufferIndex = 0;
        // Layout
        sdfVertexDesc.layouts[0].stride = sizeof(SDFVertex);
        sdfVertexDesc.layouts[0].stepFunction = MTLVertexStepFunctionPerVertex;

        MTLRenderPipelineDescriptor* sdfPipelineDesc = [[MTLRenderPipelineDescriptor alloc] init];
        sdfPipelineDesc.vertexFunction = sdfVertexFunc;
        sdfPipelineDesc.fragmentFunction = sdfFragmentFunc;
        sdfPipelineDesc.vertexDescriptor = sdfVertexDesc;
        sdfPipelineDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
        sdfPipelineDesc.sampleCount = _actualSampleCount;

        // Enable blending for anti-aliasing
        sdfPipelineDesc.colorAttachments[0].blendingEnabled = YES;
        sdfPipelineDesc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorSourceAlpha;
        sdfPipelineDesc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        sdfPipelineDesc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
        sdfPipelineDesc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        _sdfPipelineState = (__bridge_retained void*)[mtlDevice newRenderPipelineStateWithDescriptor:sdfPipelineDesc error:&error];
        TrackSampleCountedPipeline((__bridge void*)sdfPipelineDesc, &_sdfPipelineState);
        if (!_sdfPipelineState) {
            NSLog(@"Failed to create SDF pipeline state: %@", error);
        }

    }

    // Create textured pipeline for text rendering
    NSString* texturedShaderSource = @R"(
        #include <metal_stdlib>
        using namespace metal;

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

        struct Uniforms {
            float2 viewportSize;
        };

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

        // SDF-based rounded clip support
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

        fragment float4 texturedFragmentShader(TexturedVertexOut in [[stage_in]],
                                                texture2d<float> tex [[texture(0)]],
                                                sampler texSampler [[sampler(0)]],
                                                constant ClipUniforms& clipData [[buffer(2)]],
                                                constant float& luminanceAsAlpha [[buffer(3)]]) {
            float4 texColor = tex.sample(texSampler, in.texCoord);
            float4 color;
            if (luminanceAsAlpha > 0.5) {
                // Luminance-as-alpha: red channel as alpha, tint color as RGB
                float alpha = texColor.r;
                color = float4(in.color.rgb * in.color.a * alpha,
                               alpha * in.color.a);
            } else {
                // Normal: texture RGB × tint, texture alpha × tint alpha
                color = float4(texColor.rgb * in.color.rgb * in.color.a,
                               texColor.a * in.color.a);
            }
            // SDF clip (premultiplied: multiply entire color by clip alpha)
            if (clipData.clipCount > 0) {
                color *= computeClipAlpha(in.position.xy, clipData);
            }
            return color;
        }
    )";

    id<MTLLibrary> texturedLibrary = [mtlDevice newLibraryWithSource:texturedShaderSource options:nil error:&error];
    if (!texturedLibrary) {
        NSLog(@"Failed to create textured shader library: %@", error);
    } else {
        id<MTLFunction> texturedVertexFunc = [texturedLibrary newFunctionWithName:@"texturedVertexShader"];
        id<MTLFunction> texturedFragmentFunc = [texturedLibrary newFunctionWithName:@"texturedFragmentShader"];

        MTLVertexDescriptor* texturedVertexDesc = [[MTLVertexDescriptor alloc] init];
        // Position
        texturedVertexDesc.attributes[0].format = MTLVertexFormatFloat2;
        texturedVertexDesc.attributes[0].offset = 0;
        texturedVertexDesc.attributes[0].bufferIndex = 0;
        // TexCoord
        texturedVertexDesc.attributes[1].format = MTLVertexFormatFloat2;
        texturedVertexDesc.attributes[1].offset = sizeof(float) * 2;
        texturedVertexDesc.attributes[1].bufferIndex = 0;
        // Color
        texturedVertexDesc.attributes[2].format = MTLVertexFormatFloat4;
        texturedVertexDesc.attributes[2].offset = sizeof(float) * 4;
        texturedVertexDesc.attributes[2].bufferIndex = 0;
        // Layout
        texturedVertexDesc.layouts[0].stride = sizeof(TexturedVertex);
        texturedVertexDesc.layouts[0].stepFunction = MTLVertexStepFunctionPerVertex;

        MTLRenderPipelineDescriptor* texturedPipelineDesc = [[MTLRenderPipelineDescriptor alloc] init];
        texturedPipelineDesc.vertexFunction = texturedVertexFunc;
        texturedPipelineDesc.fragmentFunction = texturedFragmentFunc;
        texturedPipelineDesc.vertexDescriptor = texturedVertexDesc;
        texturedPipelineDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
        texturedPipelineDesc.sampleCount = _actualSampleCount;

        // Enable blending for text (premultiplied alpha)
        texturedPipelineDesc.colorAttachments[0].blendingEnabled = YES;
        texturedPipelineDesc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorOne; // Premultiplied
        texturedPipelineDesc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        texturedPipelineDesc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
        texturedPipelineDesc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        _texturedPipelineState = (__bridge_retained void*)[mtlDevice newRenderPipelineStateWithDescriptor:texturedPipelineDesc error:&error];
        TrackSampleCountedPipeline((__bridge void*)texturedPipelineDesc, &_texturedPipelineState);
        if (!_texturedPipelineState) {
            NSLog(@"Failed to create textured pipeline state: %@", error);
        }

        // REPLACE variant (#642): a blended compositing layer resolves to a
        // texture that ALREADY contains the backdrop, so it has to overwrite
        // the region rather than composite onto it - source-over would add the
        // backdrop a second time wherever it is not fully opaque.
        texturedPipelineDesc.colorAttachments[0].blendingEnabled = NO;
        _texturedReplacePipelineState = (__bridge_retained void*)[mtlDevice newRenderPipelineStateWithDescriptor:texturedPipelineDesc error:&error];
        TrackSampleCountedPipeline((__bridge void*)texturedPipelineDesc, &_texturedReplacePipelineState);
        if (!_texturedReplacePipelineState) {
            NSLog(@"Failed to create textured replace pipeline state: %@", error);
        }

    }

    // Create sampler states for textured quads (bilinear vs nearest-neighbor)
    {
        MTLSamplerDescriptor* samplerDesc = [[MTLSamplerDescriptor alloc] init];
        samplerDesc.minFilter = MTLSamplerMinMagFilterLinear;
        samplerDesc.magFilter = MTLSamplerMinMagFilterLinear;
        samplerDesc.mipFilter = MTLSamplerMipFilterLinear;
        _linearSamplerState = (__bridge_retained void*)[mtlDevice newSamplerStateWithDescriptor:samplerDesc];

        samplerDesc.minFilter = MTLSamplerMinMagFilterNearest;
        samplerDesc.magFilter = MTLSamplerMinMagFilterNearest;
        samplerDesc.mipFilter = MTLSamplerMipFilterNearest;
        _nearestSamplerState = (__bridge_retained void*)[mtlDevice newSamplerStateWithDescriptor:samplerDesc];
    }

    // Create gradient pipeline for linear/radial gradients with SDF masking
    NSString* gradientShaderSource = @R"(
        #include <metal_stdlib>
        using namespace metal;

        struct GradientVertexIn {
            float2 position [[attribute(0)]];
            float2 uv [[attribute(1)]];
            float4 rectBounds [[attribute(2)]];  // x, y, width, height
            float4 shapeParams [[attribute(3)]]; // cornerRadiusTL, gradientType, cornerRadiusTR, cornerRadiusBR
            float4 gradientParams [[attribute(4)]]; // angle, centerX, centerY, cornerRadiusBL
            float2 radiusParams [[attribute(5)]]; // radiusX, radiusY
            float4 color0 [[attribute(6)]];
            float4 color1 [[attribute(7)]];
        };

        struct GradientVertexOut {
            float4 position [[position]];
            float2 uv;
            float4 rectBounds;
            float4 shapeParams;
            float4 gradientParams;
            float2 radiusParams;
            float4 color0;
            float4 color1;
            float2 pixelPos;
            float4 cornerRadii; // TL, TR, BR, BL
        };

        struct Uniforms {
            float2 viewportSize;
        };

        vertex GradientVertexOut gradientVertexShader(GradientVertexIn in [[stage_in]],
                                                       constant Uniforms& uniforms [[buffer(1)]]) {
            GradientVertexOut out;
            float2 pixelPos = in.position;
            float2 clipPos = (pixelPos / uniforms.viewportSize) * 2.0 - 1.0;
            clipPos.y = -clipPos.y;
            out.position = float4(clipPos, 0.0, 1.0);
            out.uv = in.uv;
            out.rectBounds = in.rectBounds;
            out.shapeParams = in.shapeParams;
            out.gradientParams = in.gradientParams;
            out.radiusParams = in.radiusParams;
            out.color0 = in.color0;
            out.color1 = in.color1;
            out.pixelPos = pixelPos;
            // Assemble per-corner radii: {TL, TR, BR, BL}
            out.cornerRadii = float4(in.shapeParams.x, in.shapeParams.z, in.shapeParams.w, in.gradientParams.w);
            return out;
        }

        // SDF for a rounded rectangle with per-corner radii (y-down)
        float sdRoundedBoxGrad(float2 p, float2 center, float2 halfSize, float4 r) {
            float2 q = p - center;
            r.xy = (q.x > 0.0) ? r.yz : float2(r.x, r.w);
            r.x  = (q.y < 0.0) ? r.x : r.y;
            float2 d = abs(q) - halfSize + r.x;
            return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)) - r.x;
        }

        // SDF-based rounded clip support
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

        fragment float4 gradientFragmentShader(GradientVertexOut in [[stage_in]],
                                                constant ClipUniforms& clipData [[buffer(2)]]) {
            float2 rectPos = in.rectBounds.xy;
            float2 rectSize = in.rectBounds.zw;
            float2 center = rectPos + rectSize * 0.5;
            float2 halfSize = rectSize * 0.5;
            float gradientType = in.shapeParams.y;

            // Checker (type 2, FillCheckerRect #1274): radiusParams is the cells
            // across and down, so a pixel takes the cell its centre is in, as
            // nearest sampling of a checker texture over the rect did. Clamped
            // so a centre just past the edge takes the edge cell. No rounded
            // mask: the quad's own edge, as a textured quad's.
            if (gradientType > 1.5) {
                float2 c = floor(clamp(in.uv * in.radiusParams, float2(0.0), max(in.radiusParams - 1e-3, float2(0.0))));
                float4 cc = fmod(c.x + c.y, 2.0) < 0.5 ? in.color0 : in.color1;
                float ca = cc.a * (clipData.clipCount > 0 ? computeClipAlpha(in.pixelPos, clipData) : 1.0);
                return float4(cc.rgb, ca);
            }

            // Calculate gradient position (0-1)
            float t;
            if (gradientType < 0.5) {
                // Linear gradient
                float angle = in.gradientParams.x;
                float2 dir = float2(cos(angle), sin(angle));
                // UV is 0-1, transform to centered coordinates
                float2 uv = in.uv - 0.5;
                t = dot(uv, dir) + 0.5;
            } else {
                // Radial gradient
                float2 gradCenter = float2(in.gradientParams.y, in.gradientParams.z);
                float2 radius = in.radiusParams;
                float2 uv = in.uv;
                float2 delta = (uv - gradCenter) / radius;
                t = length(delta);
            }
            t = clamp(t, 0.0, 1.0);

            // Interpolate in PREMULTIPLIED space (#578). Mixing straight
            // (unpremultiplied) colours drags RGB toward the end stop's colour
            // as its alpha falls, so `linear-gradient(#fff, transparent)` -
            // where CSS defines `transparent` as rgba(0,0,0,0) - dipped ~16
            // levels DARKER than the backdrop before disappearing. Browsers
            // premultiply gradients for exactly this reason. Unpremultiplied
            // again on the way out because this pipeline's blend state expects
            // straight colour with alpha applied separately below.
            float4 p0 = float4(in.color0.rgb * in.color0.a, in.color0.a);
            float4 p1 = float4(in.color1.rgb * in.color1.a, in.color1.a);
            float4 pm = mix(p0, p1, t);
            float4 color = float4(pm.a > 0.0 ? pm.rgb / pm.a : float3(0.0), pm.a);

            // Apply SDF mask for rounded corners
            float dist = sdRoundedBoxGrad(in.pixelPos, center, halfSize, in.cornerRadii);
            float alpha = smoothstep(1.0, -1.0, dist);

            // Apply SDF clip
            if (clipData.clipCount > 0) {
                alpha *= computeClipAlpha(in.pixelPos, clipData);
            }

            return float4(color.rgb, color.a * alpha);
        }
    )";

    id<MTLLibrary> gradientLibrary = [mtlDevice newLibraryWithSource:gradientShaderSource options:nil error:&error];
    if (!gradientLibrary) {
        NSLog(@"Failed to create gradient shader library: %@", error);
    } else {
        id<MTLFunction> gradientVertexFunc = [gradientLibrary newFunctionWithName:@"gradientVertexShader"];
        id<MTLFunction> gradientFragmentFunc = [gradientLibrary newFunctionWithName:@"gradientFragmentShader"];

        MTLVertexDescriptor* gradientVertexDesc = [[MTLVertexDescriptor alloc] init];
        // Position (float2)
        gradientVertexDesc.attributes[0].format = MTLVertexFormatFloat2;
        gradientVertexDesc.attributes[0].offset = offsetof(GradientVertex, x);
        gradientVertexDesc.attributes[0].bufferIndex = 0;
        // UV (float2)
        gradientVertexDesc.attributes[1].format = MTLVertexFormatFloat2;
        gradientVertexDesc.attributes[1].offset = offsetof(GradientVertex, u);
        gradientVertexDesc.attributes[1].bufferIndex = 0;
        // RectBounds (float4)
        gradientVertexDesc.attributes[2].format = MTLVertexFormatFloat4;
        gradientVertexDesc.attributes[2].offset = offsetof(GradientVertex, rectX);
        gradientVertexDesc.attributes[2].bufferIndex = 0;
        // ShapeParams - cornerRadiusTL, gradientType, cornerRadiusTR, cornerRadiusBR (float4)
        gradientVertexDesc.attributes[3].format = MTLVertexFormatFloat4;
        gradientVertexDesc.attributes[3].offset = offsetof(GradientVertex, cornerRadiusTL);
        gradientVertexDesc.attributes[3].bufferIndex = 0;
        // GradientParams - angle, centerX, centerY, cornerRadiusBL (float4)
        gradientVertexDesc.attributes[4].format = MTLVertexFormatFloat4;
        gradientVertexDesc.attributes[4].offset = offsetof(GradientVertex, angle);
        gradientVertexDesc.attributes[4].bufferIndex = 0;
        // RadiusParams - radiusX, radiusY (float2)
        gradientVertexDesc.attributes[5].format = MTLVertexFormatFloat2;
        gradientVertexDesc.attributes[5].offset = offsetof(GradientVertex, radiusX);
        gradientVertexDesc.attributes[5].bufferIndex = 0;
        // Color0 (float4)
        gradientVertexDesc.attributes[6].format = MTLVertexFormatFloat4;
        gradientVertexDesc.attributes[6].offset = offsetof(GradientVertex, r0);
        gradientVertexDesc.attributes[6].bufferIndex = 0;
        // Color1 (float4)
        gradientVertexDesc.attributes[7].format = MTLVertexFormatFloat4;
        gradientVertexDesc.attributes[7].offset = offsetof(GradientVertex, r1);
        gradientVertexDesc.attributes[7].bufferIndex = 0;
        // Layout
        gradientVertexDesc.layouts[0].stride = sizeof(GradientVertex);
        gradientVertexDesc.layouts[0].stepFunction = MTLVertexStepFunctionPerVertex;

        MTLRenderPipelineDescriptor* gradientPipelineDesc = [[MTLRenderPipelineDescriptor alloc] init];
        gradientPipelineDesc.vertexFunction = gradientVertexFunc;
        gradientPipelineDesc.fragmentFunction = gradientFragmentFunc;
        gradientPipelineDesc.vertexDescriptor = gradientVertexDesc;
        gradientPipelineDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
        gradientPipelineDesc.sampleCount = _actualSampleCount;

        // Enable blending
        gradientPipelineDesc.colorAttachments[0].blendingEnabled = YES;
        gradientPipelineDesc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorSourceAlpha;
        gradientPipelineDesc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        gradientPipelineDesc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
        gradientPipelineDesc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        _gradientPipelineState = (__bridge_retained void*)[mtlDevice newRenderPipelineStateWithDescriptor:gradientPipelineDesc error:&error];
        TrackSampleCountedPipeline((__bridge void*)gradientPipelineDesc, &_gradientPipelineState);
        if (!_gradientPipelineState) {
            NSLog(@"Failed to create gradient pipeline state: %@", error);
        }

    }

    // Create stencil pipeline and depth-stencil states
    CreateStencilPipeline();
    CreateDepthStencilStates();

    // Eagerly compile all compute shaders into a unified library
    CompileComputePipelines();
}


void MetalRenderer::CreateStencilPipeline() {
    id<MTLDevice> mtlDevice = (__bridge id<MTLDevice>)_device;
    NSError* error = nil;

    // Stencil shader - just writes to stencil, no color output
    // Uses the same SDF rounded rect calculation but only outputs to stencil
    NSString* stencilShaderSource = @R"(
        #include <metal_stdlib>
        using namespace metal;

        struct StencilVertexIn {
            float2 position [[attribute(0)]];
            float4 rectBounds [[attribute(1)]];  // x, y, width, height
            float cornerRadius [[attribute(2)]];
        };

        struct StencilVertexOut {
            float4 position [[position]];
            float4 rectBounds;
            float cornerRadius;
            float2 pixelPos;
        };

        struct Uniforms {
            float2 viewportSize;
        };

        vertex StencilVertexOut stencilVertexShader(StencilVertexIn in [[stage_in]],
                                                     constant Uniforms& uniforms [[buffer(1)]]) {
            StencilVertexOut out;
            float2 pixelPos = in.position;
            float2 clipPos = (pixelPos / uniforms.viewportSize) * 2.0 - 1.0;
            clipPos.y = -clipPos.y;
            out.position = float4(clipPos, 0.0, 1.0);
            out.rectBounds = in.rectBounds;
            out.cornerRadius = in.cornerRadius;
            out.pixelPos = pixelPos;
            return out;
        }

        // SDF for a rounded rectangle
        float sdRoundedRectStencil(float2 p, float2 center, float2 halfSize, float radius) {
            float2 d = abs(p - center) - halfSize + radius;
            return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;
        }

        fragment float4 stencilFragmentShader(StencilVertexOut in [[stage_in]]) {
            float2 rectPos = in.rectBounds.xy;
            float2 rectSize = in.rectBounds.zw;
            float2 center = rectPos + rectSize * 0.5;
            float2 halfSize = rectSize * 0.5;
            float cornerRadius = in.cornerRadius;

            float dist = sdRoundedRectStencil(in.pixelPos, center, halfSize, cornerRadius);

            // Discard pixels outside the rounded rect
            if (dist > 0.0) {
                discard_fragment();
            }

            // Return any color (won't be written due to color write mask)
            return float4(0, 0, 0, 1);
        }
    )";

    id<MTLLibrary> stencilLibrary = [mtlDevice newLibraryWithSource:stencilShaderSource options:nil error:&error];
    if (!stencilLibrary) {
        NSLog(@"Failed to create stencil shader library: %@", error);
        return;
    }

    id<MTLFunction> stencilVertexFunc = [stencilLibrary newFunctionWithName:@"stencilVertexShader"];
    id<MTLFunction> stencilFragmentFunc = [stencilLibrary newFunctionWithName:@"stencilFragmentShader"];

    // Vertex descriptor for stencil shader
    MTLVertexDescriptor* stencilVertexDesc = [[MTLVertexDescriptor alloc] init];
    // Position (float2)
    stencilVertexDesc.attributes[0].format = MTLVertexFormatFloat2;
    stencilVertexDesc.attributes[0].offset = 0;
    stencilVertexDesc.attributes[0].bufferIndex = 0;
    // RectBounds (float4)
    stencilVertexDesc.attributes[1].format = MTLVertexFormatFloat4;
    stencilVertexDesc.attributes[1].offset = sizeof(float) * 2;
    stencilVertexDesc.attributes[1].bufferIndex = 0;
    // CornerRadius (float)
    stencilVertexDesc.attributes[2].format = MTLVertexFormatFloat;
    stencilVertexDesc.attributes[2].offset = sizeof(float) * 6;
    stencilVertexDesc.attributes[2].bufferIndex = 0;
    // Layout: float2 pos + float4 bounds + float radius = 7 floats
    stencilVertexDesc.layouts[0].stride = sizeof(float) * 7;
    stencilVertexDesc.layouts[0].stepFunction = MTLVertexStepFunctionPerVertex;

    MTLRenderPipelineDescriptor* stencilPipelineDesc = [[MTLRenderPipelineDescriptor alloc] init];
    stencilPipelineDesc.vertexFunction = stencilVertexFunc;
    stencilPipelineDesc.fragmentFunction = stencilFragmentFunc;
    stencilPipelineDesc.vertexDescriptor = stencilVertexDesc;
    stencilPipelineDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    stencilPipelineDesc.colorAttachments[0].writeMask = MTLColorWriteMaskNone;  // Don't write color
    stencilPipelineDesc.stencilAttachmentPixelFormat = MTLPixelFormatStencil8;
    stencilPipelineDesc.sampleCount = _actualSampleCount;

    _stencilPipelineState = (__bridge_retained void*)[mtlDevice newRenderPipelineStateWithDescriptor:stencilPipelineDesc error:&error];
    TrackSampleCountedPipeline((__bridge void*)stencilPipelineDesc, &_stencilPipelineState);
    if (!_stencilPipelineState) {
        NSLog(@"Failed to create stencil pipeline state: %@", error);
    }
}

void MetalRenderer::CreateDepthStencilStates() {
    id<MTLDevice> mtlDevice = (__bridge id<MTLDevice>)_device;

    // State for writing to stencil (increment on pass)
    {
        MTLDepthStencilDescriptor* desc = [[MTLDepthStencilDescriptor alloc] init];
        MTLStencilDescriptor* stencilDesc = [[MTLStencilDescriptor alloc] init];
        stencilDesc.stencilCompareFunction = MTLCompareFunctionAlways;
        stencilDesc.stencilFailureOperation = MTLStencilOperationKeep;
        stencilDesc.depthFailureOperation = MTLStencilOperationKeep;
        stencilDesc.depthStencilPassOperation = MTLStencilOperationIncrementClamp;
        desc.frontFaceStencil = stencilDesc;
        desc.backFaceStencil = stencilDesc;
        _depthStencilStateWrite = (__bridge_retained void*)[mtlDevice newDepthStencilStateWithDescriptor:desc];
    }

    // State for testing stencil (only draw where stencil >= reference)
    {
        MTLDepthStencilDescriptor* desc = [[MTLDepthStencilDescriptor alloc] init];
        MTLStencilDescriptor* stencilDesc = [[MTLStencilDescriptor alloc] init];
        stencilDesc.stencilCompareFunction = MTLCompareFunctionLessEqual;  // Pass if ref <= stencil
        stencilDesc.stencilFailureOperation = MTLStencilOperationKeep;
        stencilDesc.depthFailureOperation = MTLStencilOperationKeep;
        stencilDesc.depthStencilPassOperation = MTLStencilOperationKeep;
        desc.frontFaceStencil = stencilDesc;
        desc.backFaceStencil = stencilDesc;
        _depthStencilStateTest = (__bridge_retained void*)[mtlDevice newDepthStencilStateWithDescriptor:desc];
    }

    // State for no stencil test (normal rendering)
    {
        MTLDepthStencilDescriptor* desc = [[MTLDepthStencilDescriptor alloc] init];
        _depthStencilStateNone = (__bridge_retained void*)[mtlDevice newDepthStencilStateWithDescriptor:desc];
    }
}

void MetalRenderer::CompileComputePipelines() {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        if (!device) return;

        // Unified MSL source with all 10 compute kernels
        NSString* unifiedSource = @R"(
            #include <metal_stdlib>
            using namespace metal;

            // ============================================================
            // Ordered dither (#574)
            // ============================================================
            //
            // Byte-identical twin of DITHER_PRELUDE_MSL in js/src/nodes/_dither.ts
            // and kDitherHLSLPrelude in D2DRenderer.cpp. Keep all three in sync;
            // the kernel-parity fixture is what catches a drift.
            //
            // Bayer 4x4, +/-0.5 LSB, position-only so it stays deterministic and
            // reproducible across platforms and re-renders. See _dither.ts for why
            // ordered rather than hash or blue noise.
            inline float3 magerieDither8(float3 c, uint2 gid) {
                const float bayer4[16] = {
                     0.0/16.0,  8.0/16.0,  2.0/16.0, 10.0/16.0,
                    12.0/16.0,  4.0/16.0, 14.0/16.0,  6.0/16.0,
                     3.0/16.0, 11.0/16.0,  1.0/16.0,  9.0/16.0,
                    15.0/16.0,  7.0/16.0, 13.0/16.0,  5.0/16.0
                };
                uint idx = (gid.y & 3u) * 4u + (gid.x & 3u);
                float t = (bayer4[idx] - 0.5) / 255.0;
                return saturate(c + t);
            }

            // ============================================================
            // Noise shader types and helpers
            // ============================================================

            struct NoiseParams {
                float scale;      // X-axis frequency
                float scaleY;     // Y-axis frequency (anisotropic when != scale)
                float persistence;
                int seed;
                int octaves;
                int noiseType;  // 0=perlin, 1=simplex, 2=voronoi, 3=white
                int width;
                int height;
                float offsetX;
                float offsetY;
                int voronoiMode;  // 0=F1, 1=F2, 2=F2-F1, 3=Cell (voronoi only)
                float lacunarity; // frequency multiplier per octave (#588)
                float warp;       // domain-warp strength, 0 = off (#588)
                int fractal;      // 0=standard, 1=ridged, 2=billow (#588)
                int tile;         // 1 = seamless: every octave's lattice wraps at the output edge
            };

            // Tileable noise: wrap a lattice cell id into [0, period). Period
            // 0 = no wrap (the untiled path, byte-identical to before). The
            // lattice hashes wrapped ids, so a sample at uv+1 lands on the
            // SAME gradients / cell points as uv and the output tiles exactly.
            //
            // Integer arithmetic on purpose: `c - period * floor(c / period)`
            // trips on Metal's fast-math division - 33.0 / 33.0 evaluates a
            // hair under 1.0 (rcp-based divide), floors to 0, and the last
            // cell before the seam hashes id 33 instead of 0. Both ids are
            // small exact integers, so the integer modulo is exact.
            float2 wrapCell(float2 c, float2 period) {
                if (period.x <= 0.0) return c;
                int2 ci = int2(c);
                int2 pi = int2(period);
                int2 m = ci - pi * (ci / pi);          // truncating division
                m += select(int2(0), pi, m < 0);       // fold negatives up
                return float2(m);
            }

            // Lattice hash for every type: pcg3d (Jarzynski and Olano, JCGT 2020)
            // on the whole-number cell id and seed, top 24 bits to [0, 1). Integer
            // math, so the HLSL twin matches bit for bit. Not a float hash (#1251).
            float hash(float2 p, int seed) {
                uint3 v = uint3(uint(int(p.x)), uint(int(p.y)), uint(seed));
                v = v * 1664525u + 1013904223u;
                v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
                v ^= v >> 16u;
                v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
                return float(v.x >> 8u) * (1.0 / 16777216.0);
            }

            float2 grad(int2 i, int seed) {
                float a = hash(float2(i), seed) * 6.28318530718;
                return float2(cos(a), sin(a));
            }

            float fade(float t) {
                return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
            }

            float perlinNoise(float2 p, int seed, float2 period) {
                float2 c = floor(p);
                float2 f = fract(p);

                float2 u = float2(fade(f.x), fade(f.y));

                // Corner ids wrap INDIVIDUALLY: the (1,1) corner of the last
                // cell is the (0,0) corner of the first, which is what makes
                // the last cell's interpolation land back on the first cell.
                float2 g00 = grad(int2(wrapCell(c + float2(0.0, 0.0), period)), seed);
                float2 g10 = grad(int2(wrapCell(c + float2(1.0, 0.0), period)), seed);
                float2 g01 = grad(int2(wrapCell(c + float2(0.0, 1.0), period)), seed);
                float2 g11 = grad(int2(wrapCell(c + float2(1.0, 1.0), period)), seed);

                float n00 = dot(g00, f - float2(0.0, 0.0));
                float n10 = dot(g10, f - float2(1.0, 0.0));
                float n01 = dot(g01, f - float2(0.0, 1.0));
                float n11 = dot(g11, f - float2(1.0, 1.0));

                float nx0 = mix(n00, n10, u.x);
                float nx1 = mix(n01, n11, u.x);

                return mix(nx0, nx1, u.y);
            }

            float simplexNoise(float2 p, int seed) {
                const float K1 = 0.366025404;
                const float K2 = 0.211324865;

                float2 i = floor(p + (p.x + p.y) * K1);
                float2 a = p - i + (i.x + i.y) * K2;
                float2 o = (a.x > a.y) ? float2(1.0, 0.0) : float2(0.0, 1.0);
                float2 b = a - o + K2;
                float2 c = a - 1.0 + 2.0 * K2;

                float3 h = max(0.5 - float3(dot(a, a), dot(b, b), dot(c, c)), 0.0);
                float3 n = h * h * h * h * float3(
                    dot(a, grad(int2(i), seed)),
                    dot(b, grad(int2(i + o), seed)),
                    dot(c, grad(int2(i + 1.0), seed))
                );

                return dot(n, float3(70.0));
            }

            // Voronoi with F1 / F2 selection. mode 0 = F1 (distance
            // to nearest cell point; original behaviour). mode 1 = F2
            // (distance to second-nearest). mode 2 = F2-F1 (gap
            // between them; small at cell boundaries where d1 ≈ d2,
            // larger at cell centres -- the "cells" / cracks pattern).
            float voronoiNoise(float2 p, int seed, int mode, float2 period) {
                float2 i = floor(p);
                float2 f = fract(p);

                float d1 = 1.0;  // smallest distance
                float d2 = 1.0;  // second-smallest
                float2 nearestCell = i;

                for (int y = -1; y <= 1; y++) {
                    for (int x = -1; x <= 1; x++) {
                        float2 neighbor = float2(float(x), float(y));
                        // Only the HASH id wraps; the geometry stays in the
                        // unwrapped cell so distances across the seam are
                        // measured to the neighbour's true position.
                        float2 cellPos = wrapCell(i + neighbor, period);
                        float2 pointPos = neighbor + float2(hash(cellPos, seed), hash(cellPos, seed + 1000));
                        float dist = length(f - pointPos);
                        if (dist < d1) {
                            d2 = d1;
                            d1 = dist;
                            nearestCell = cellPos;
                        } else if (dist < d2) {
                            d2 = dist;
                        }
                    }
                }

                if (mode == 1) return d2;
                if (mode == 2) return d2 - d1;
                // Cell (#588): the nearest cell's own random value, so the
                // output is flat facets rather than a distance field. This is
                // the shape scales / tiles / crystal patterns are built from,
                // and it is not derivable from the distance modes downstream.
                if (mode == 3) return hash(nearestCell, seed + 7777);
                return d1;
            }

            float whiteNoise(float2 p, int seed, float2 period) {
                return hash(wrapCell(floor(p), period), seed);
            }

            // One octave of the chosen base, normalised to 0..1 so the fractal
            // shaping below has a consistent domain whatever the base is.
            // `period` > 0 is the tileable lattice period for this octave.
            // Simplex sits on a skewed lattice that has no rectangular period,
            // so a tiled Simplex evaluates the Perlin lattice instead (same
            // gradient hash, same seed - a close cousin, not a swap to a
            // different family).
            float noiseOctave(float2 p, int seed, int noiseType, int voronoiMode, float2 period) {
                if (noiseType == 0) return perlinNoise(p, seed, period) * 0.5 + 0.5;
                if (noiseType == 1) {
                    if (period.x > 0.0) return perlinNoise(p, seed, period) * 0.5 + 0.5;
                    return simplexNoise(p, seed) * 0.5 + 0.5;
                }
                if (noiseType == 2) return voronoiNoise(p, seed, voronoiMode, period);
                return whiteNoise(p, seed, period);
            }

            // Tileable lattice period for one octave: the base scale times the
            // octave frequency, snapped to a whole number of cells so the
            // lattice closes on itself at the output edge. Snapping the
            // FREQUENCY (not just the hash) is what keeps a non-integer scale
            // or lacunarity seamless - the octave is resampled at the snapped
            // frequency, so the last cell ends exactly on the edge.
            float2 tilePeriod(float2 baseScale, float frequency) {
                return max(round(baseScale * frequency), float2(1.0));
            }

            // Fractal shaping (#588). Applied PER OCTAVE, which is what makes
            // ridged and billow read as their own families rather than as a
            // post-hoc curve on the summed result: the sharp creases come from
            // folding every octave, not from folding the total once.
            //   0 standard - the base as-is
            //   1 ridged   - 1 - |2n-1|, creases at the zero crossings: veins,
            //                ridges, fibres, cracked surfaces
            //   2 billow   - |2n-1|, puffed lobes: clouds, blotches, rust
            float shapeOctave(float n, int fractal) {
                if (fractal == 1) { float r = 1.0 - abs(2.0 * n - 1.0); return r * r; }
                if (fractal == 2) return abs(2.0 * n - 1.0);
                return n;
            }

            // `baseScale` / `tile`: when tiling, each octave samples at the
            // snapped period instead of `p * frequency` (see tilePeriod). The
            // untiled branch keeps the original expression verbatim so every
            // saved graph stays byte-identical.
            float fbm(float2 p, int seed, int octaves, float persistence, int noiseType,
                      int voronoiMode, float lacunarity, int fractal,
                      float2 baseScale, int tile) {
                float value = 0.0;
                float amplitude = 1.0;
                float frequency = 1.0;
                float maxValue = 0.0;

                for (int i = 0; i < octaves; i++) {
                    float2 period = float2(0.0);
                    float2 q = p * frequency;
                    if (tile != 0) {
                        period = tilePeriod(baseScale, frequency);
                        q = p * (period / baseScale);
                    }
                    float n = noiseOctave(q, seed + i * 1000, noiseType, voronoiMode, period);
                    value += shapeOctave(n, fractal) * amplitude;
                    maxValue += amplitude;
                    amplitude *= persistence;
                    frequency *= lacunarity;
                }

                return value / maxValue;
            }

            // Domain warp (#588): offset the sample position by a second noise
            // field before evaluating. This is the single biggest quality lever
            // for grunge - it turns round fBm blobs into torn, capillary shapes.
            // Building it by hand needs a second generator plus a Warp node;
            // the fantasy-button fixture spends exactly that pair (rustFine +
            // rustWarp) on it.
            float2 warpPosition(float2 p, int seed, float strength, float2 baseScale, int tile) {
                if (strength <= 0.0) return p;
                // Sampled at half the base frequency: a warp field finer than
                // what it displaces just adds noise instead of shaping it.
                if (tile != 0) {
                    // A tiled result needs a tiled displacement field: the
                    // warp itself rides the periodic Perlin lattice at the
                    // snapped half-frequency, so p + warp(p) is periodic too.
                    float2 period = tilePeriod(baseScale, 0.5);
                    float2 q = p * (period / baseScale);
                    float wx = perlinNoise(q + float2(11.3, 5.1), seed + 31337, period);
                    float wy = perlinNoise(q + float2(-7.7, 19.4), seed + 92717, period);
                    return p + float2(wx, wy) * strength;
                }
                float2 q = p * 0.5;
                float wx = simplexNoise(q + float2(11.3, 5.1), seed + 31337);
                float wy = simplexNoise(q + float2(-7.7, 19.4), seed + 92717);
                return p + float2(wx, wy) * strength;
            }

            kernel void generateNoise(
                texture2d<float, access::write> output [[texture(0)]],
                constant NoiseParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float2 uv = float2(gid) / float2(params.width, params.height);
                uv.x += params.offsetX;
                uv.y += params.offsetY;
                // Anisotropic sampling: separate X / Y frequencies. With
                // scaleY == scale this reproduces the previous isotropic
                // behaviour; with scaleY != scale the noise function gets
                // sampled at non-uniform coordinates, producing real
                // stretched-along-one-axis content (wood grain, grass blades,
                // sand ripples) rather than the pixel-stretch artefacts a
                // post-hoc Transform would give.
                float2 baseScale = float2(params.scale, params.scaleY);
                float2 p = uv * baseScale;
                p = warpPosition(p, params.seed, params.warp, baseScale, params.tile);

                // Single-octave white noise stays a straight hash - fBm over it
                // would just average toward grey.
                float value;
                if (params.octaves > 1 && params.noiseType != 3) {
                    value = fbm(p, params.seed, params.octaves, params.persistence,
                                params.noiseType, params.voronoiMode,
                                params.lacunarity, params.fractal,
                                baseScale, params.tile);
                } else {
                    float2 period = float2(0.0);
                    if (params.tile != 0) {
                        period = tilePeriod(baseScale, 1.0);
                        p = p * (period / baseScale);
                    }
                    value = shapeOctave(
                        noiseOctave(p, params.seed, params.noiseType, params.voronoiMode, period),
                        params.fractal);
                }

                value = clamp(value, 0.0, 1.0);

                // NOT dithered (#574). Noise is a DATA generator - height
                // fields, masks, scatter drivers - read by later passes rather
                // than displayed, and dithering an intermediate adds noise the
                // next stage amplifies. It also destroys the flat facets that
                // voronoi Cell mode exists to produce. Dither belongs at the
                // last write before display, which for a procedural field is
                // downstream of here.
                output.write(float4(value, value, value, 1.0), gid);
            }

            // ============================================================
            // Blend shader
            // ============================================================

            struct BlendParams {
                int blendMode;
                float opacity;
                int width;
                int height;
            };

            float overlayChannel(float base, float blend) {
                if (base < 0.5) {
                    return 2.0 * base * blend;
                } else {
                    return 1.0 - 2.0 * (1.0 - base) * (1.0 - blend);
                }
            }

            float softLightChannel(float base, float blend) {
                if (blend <= 0.5) {
                    return base - (1.0 - 2.0 * blend) * base * (1.0 - base);
                } else {
                    float d = (base <= 0.25)
                        ? ((16.0 * base - 12.0) * base + 4.0) * base
                        : sqrt(base);
                    return base + (2.0 * blend - 1.0) * (d - base);
                }
            }

            float hardLightChannel(float base, float blend) {
                // Hard Light is Overlay with base/blend swapped
                if (blend < 0.5) {
                    return 2.0 * base * blend;
                } else {
                    return 1.0 - 2.0 * (1.0 - base) * (1.0 - blend);
                }
            }

            float colorDodgeChannel(float base, float blend) {
                if (base <= 0.0) return 0.0;
                if (blend >= 1.0) return 1.0;
                return min(1.0, base / (1.0 - blend));
            }

            float colorBurnChannel(float base, float blend) {
                if (base >= 1.0) return 1.0;
                if (blend <= 0.0) return 0.0;
                return 1.0 - min(1.0, (1.0 - base) / blend);
            }

            float vividLightChannel(float base, float blend) {
                if (blend <= 0.5) {
                    return colorBurnChannel(base, 2.0 * blend);
                } else {
                    return colorDodgeChannel(base, 2.0 * (blend - 0.5));
                }
            }

            float linearLightChannel(float base, float blend) {
                return clamp(base + 2.0 * blend - 1.0, 0.0, 1.0);
            }

            float pinLightChannel(float base, float blend) {
                if (blend <= 0.5) {
                    return min(base, 2.0 * blend);
                } else {
                    return max(base, 2.0 * blend - 1.0);
                }
            }

            // W3C non-separable blend mode helpers (luma-weighted luminosity).
            // Reference: W3C Compositing and Blending Level 1 spec, section 13.

            float lumW3C(float3 c) {
                return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
            }

            // l lies between n and x, so l == n (or x == l) means every
            // channel is already l: leave c alone, the limit of the
            // division. Unguarded it is 0/0, a NaN that composite carries
            // even through a fully transparent top (#802; the D3D11 twin
            // stored it as black). Same guard in D2DRenderer.cpp.
            float3 clipColor(float3 c) {
                float l = lumW3C(c);
                float n = min(c.r, min(c.g, c.b));
                float x = max(c.r, max(c.g, c.b));
                if (n < 0.0 && l > n) {
                    c = l + (c - l) * l / (l - n);
                }
                if (x > 1.0 && x > l) {
                    c = l + (c - l) * (1.0 - l) / (x - l);
                }
                return c;
            }

            float3 setLum(float3 c, float l) {
                float d = l - lumW3C(c);
                return clipColor(c + d);
            }

            float satW3C(float3 c) {
                return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
            }

            // setSat: set saturation of c to s, preserving component ordering.
            // Follows W3C spec: maps min→0, mid→scaled, max→s.
            float3 setSat(float3 c, float s) {
                // Find min/mid/max indices
                float cmin = min(c.r, min(c.g, c.b));
                float cmax = max(c.r, max(c.g, c.b));
                if (cmax == cmin) return float3(0.0);
                // Scale each component: (c[i] - cmin) * s / (cmax - cmin)
                return (c - cmin) * s / (cmax - cmin);
            }

            // Shared blend mode dispatch — avoids triplicating blend math across kernels.
            // Operates on straight (non-premultiplied) colors.
            // Blend modes: 1=multiply, 2=screen, 3=overlay, 4=add, 5=subtract,
            //   7=softLight, 8=hardLight, 9=colorDodge, 10=colorBurn,
            //   11=darken, 12=lighten, 13=difference, 14=exclusion,
            //   15=hue, 16=saturation, 17=color, 18=luminosity,
            //   19=vividLight, 20=linearLight, 21=pinLight, 22=linearBurn
            float3 applyBlendMode(float3 trueBase, float3 trueTop, int mode) {
                if (mode == 1) {
                    return trueBase * trueTop;
                } else if (mode == 2) {
                    return 1.0 - (1.0 - trueBase) * (1.0 - trueTop);
                } else if (mode == 3) {
                    return float3(
                        overlayChannel(trueBase.r, trueTop.r),
                        overlayChannel(trueBase.g, trueTop.g),
                        overlayChannel(trueBase.b, trueTop.b)
                    );
                } else if (mode == 4) {
                    return clamp(trueBase + trueTop, 0.0, 1.0);
                } else if (mode == 5) {
                    return clamp(trueBase - trueTop, 0.0, 1.0);
                } else if (mode == 7) {
                    return float3(
                        softLightChannel(trueBase.r, trueTop.r),
                        softLightChannel(trueBase.g, trueTop.g),
                        softLightChannel(trueBase.b, trueTop.b)
                    );
                } else if (mode == 8) {
                    return float3(
                        hardLightChannel(trueBase.r, trueTop.r),
                        hardLightChannel(trueBase.g, trueTop.g),
                        hardLightChannel(trueBase.b, trueTop.b)
                    );
                } else if (mode == 9) {
                    return float3(
                        colorDodgeChannel(trueBase.r, trueTop.r),
                        colorDodgeChannel(trueBase.g, trueTop.g),
                        colorDodgeChannel(trueBase.b, trueTop.b)
                    );
                } else if (mode == 10) {
                    return float3(
                        colorBurnChannel(trueBase.r, trueTop.r),
                        colorBurnChannel(trueBase.g, trueTop.g),
                        colorBurnChannel(trueBase.b, trueTop.b)
                    );
                } else if (mode == 11) {
                    return min(trueBase, trueTop);
                } else if (mode == 12) {
                    return max(trueBase, trueTop);
                } else if (mode == 13) {
                    return abs(trueBase - trueTop);
                } else if (mode == 14) {
                    return trueBase + trueTop - 2.0 * trueBase * trueTop;
                } else if (mode == 15) {
                    // Hue: hue from top, saturation+luminosity from base (W3C spec)
                    return setLum(setSat(trueTop, satW3C(trueBase)), lumW3C(trueBase));
                } else if (mode == 16) {
                    // Saturation: saturation from top, hue+luminosity from base
                    return setLum(setSat(trueBase, satW3C(trueTop)), lumW3C(trueBase));
                } else if (mode == 17) {
                    // Color: hue+saturation from top, luminosity from base
                    return setLum(trueTop, lumW3C(trueBase));
                } else if (mode == 18) {
                    // Luminosity: luminosity from top, hue+saturation from base
                    return setLum(trueBase, lumW3C(trueTop));
                } else if (mode == 19) {
                    return float3(
                        vividLightChannel(trueBase.r, trueTop.r),
                        vividLightChannel(trueBase.g, trueTop.g),
                        vividLightChannel(trueBase.b, trueTop.b)
                    );
                } else if (mode == 20) {
                    return float3(
                        linearLightChannel(trueBase.r, trueTop.r),
                        linearLightChannel(trueBase.g, trueTop.g),
                        linearLightChannel(trueBase.b, trueTop.b)
                    );
                } else if (mode == 21) {
                    return float3(
                        pinLightChannel(trueBase.r, trueTop.r),
                        pinLightChannel(trueBase.g, trueTop.g),
                        pinLightChannel(trueBase.b, trueTop.b)
                    );
                } else if (mode == 22) {
                    return clamp(trueBase + trueTop - 1.0, 0.0, 1.0);
                } else {
                    return trueTop; // fallback
                }
            }

            // All textures use premultiplied alpha.
            // Normal and erase use fast premultiplied paths (no division).
            // Other blend modes unpack to true colors for the blend computation.
            kernel void blendTextures(
                texture2d<float, access::read> baseTexture [[texture(0)]],
                texture2d<float, access::read> topTexture [[texture(1)]],
                texture2d<float, access::write> output [[texture(2)]],
                constant BlendParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 base = baseTexture.read(gid);
                float4 top = topTexture.read(gid);

                // Scale all channels by opacity (premultiplied: RGB and A scale together)
                top *= params.opacity;

                if (params.blendMode == 0) {
                    // Normal: premultiplied Porter-Duff over
                    float3 outRGB = top.rgb + base.rgb * (1.0 - top.a);
                    float outA = top.a + base.a * (1.0 - top.a);
                    output.write(float4(outRGB, outA), gid);
                } else if (params.blendMode == 6) {
                    // Erase: scale all channels by (1 - top.a)
                    output.write(base * (1.0 - top.a), gid);
                } else {
                    // Blend modes that need true (straight) colors
                    float3 trueBase = base.a > 0.001 ? base.rgb / base.a : float3(0.0);
                    float3 trueTop = top.a > 0.001 ? top.rgb / top.a : float3(0.0);
                    float3 blended = applyBlendMode(trueBase, trueTop, params.blendMode);

                    // W3C source-over composite: where base is transparent,
                    // source color comes through un-blended.
                    float3 compositedBlend = trueTop * (1.0 - base.a) + blended * base.a;
                    float outA = top.a + base.a * (1.0 - top.a);
                    float3 outRGB = compositedBlend * top.a + base.rgb * (1.0 - top.a);
                    output.write(float4(outRGB, outA), gid);
                }
            }

            // ============================================================
            // Blend masked shader
            // maskMode 0 = clip: preserve base where mask is 0
            // maskMode 1 = alphaLock: lock output alpha to mask alpha
            // ============================================================

            struct BlendMaskedParams {
                int blendMode;
                float opacity;
                int width;
                int height;
                int maskMode;
                // Region (live-preview wash blur): only [origin, origin+region)
                // is written; regionW/H <= 0 means the whole texture.
                int originX, originY;
                int regionW, regionH;
            };

            // The mask's weight at a pixel: its alpha (maskMode 0 clip, 1
            // alphaLock), or for maskMode 2 (luma clip: the Blend node's Mask)
            // its brightness. The texture is premultiplied, so a
            // transparent mask pixel weighs 0 either way.
            static float maskWeight(float4 mask, int maskMode) {
                return maskMode == 2 ? dot(mask.rgb, float3(0.299, 0.587, 0.114)) : mask.a;
            }

            // One masked-blend pixel: the whole of blendTexturesMasked's
            // arithmetic, shared with blendTexturesMaskedRegion (#452) so the
            // two write the same bytes for the same base, top and mask.
            static float4 blendMaskedPixel(float4 base, float4 top, float maskAlpha,
                                           float opacity, int blendMode, int maskMode) {
                // Scale all channels by opacity (premultiplied: RGB and A scale together)
                top *= opacity;

                float4 blendResult;
                if (blendMode == 0) {
                    // Normal: premultiplied Porter-Duff over
                    float3 outRGB = top.rgb + base.rgb * (1.0 - top.a);
                    float outA = top.a + base.a * (1.0 - top.a);
                    blendResult = float4(outRGB, outA);
                } else if (blendMode == 6) {
                    // Erase: scale all channels by (1 - top.a)
                    blendResult = base * (1.0 - top.a);
                } else {
                    float3 trueBase = base.a > 0.001 ? base.rgb / base.a : float3(0.0);
                    float3 trueTop = top.a > 0.001 ? top.rgb / top.a : float3(0.0);
                    float3 blended = applyBlendMode(trueBase, trueTop, blendMode);

                    // W3C source-over fallback for transparent base.
                    float3 compositedBlend = trueTop * (1.0 - base.a) + blended * base.a;
                    float outA = top.a + base.a * (1.0 - top.a);
                    float3 outRGB = compositedBlend * top.a + base.rgb * (1.0 - top.a);
                    blendResult = float4(outRGB, outA);
                }

                // Apply mask based on mode
                if (maskMode != 1) {
                    // Clip mode (0, and 2 by luma): interpolate between base and blend result.
                    // Where mask is 0, output = base (preserved).
                    // Where mask is 1, output = blendResult (full blend).
                    return mix(base, blendResult, maskAlpha);
                }
                // Alpha lock mode: blend colors normally but lock alpha to mask.
                // Unpremultiply the blended color, then re-premultiply with mask alpha.
                // When blend result is fully transparent (e.g. erase mode), fall back
                // to base color — alpha lock means the pixel can't be erased.
                float3 straightRGB = blendResult.a > 0.001
                    ? blendResult.rgb / blendResult.a
                    : (base.a > 0.001 ? base.rgb / base.a : float3(0.0));
                return float4(straightRGB * maskAlpha, maskAlpha);
            }

            kernel void blendTexturesMasked(
                texture2d<float, access::read> baseTexture [[texture(0)]],
                texture2d<float, access::read> topTexture [[texture(1)]],
                texture2d<float, access::read> maskTexture [[texture(2)]],
                texture2d<float, access::write> output [[texture(3)]],
                constant BlendMaskedParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (params.regionW > 0 && params.regionH > 0) {
                    if (gid.x >= uint(params.regionW) || gid.y >= uint(params.regionH)) return;
                    gid = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                }
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 base = baseTexture.read(gid);
                float4 top = topTexture.read(gid);
                float maskAlpha = maskWeight(maskTexture.read(gid), params.maskMode);
                output.write(blendMaskedPixel(base, top, maskAlpha,
                                              params.opacity, params.blendMode, params.maskMode), gid);
            }

            // blendTexturesMasked over one rect of `dest`, in place (#452):
            // `top` and `mask` are rect-sized (their (0,0) is the rect's
            // origin), `dest` is the base and the output. Same pixel function,
            // so the rect's bytes are the whole-texture kernel's bytes there.
            struct BlendMaskedRegionParams {
                int blendMode;
                float opacity;
                int maskMode;
                int originX, originY;
                int regionW, regionH;
            };

            kernel void blendTexturesMaskedRegion(
                texture2d<float, access::read_write> dest [[texture(0)]],
                texture2d<float, access::read> topTexture [[texture(1)]],
                texture2d<float, access::read> maskTexture [[texture(2)]],
                constant BlendMaskedRegionParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.regionW) || gid.y >= uint(params.regionH)) return;
                uint2 at = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                float4 base = dest.read(at);
                float4 top = topTexture.read(gid);
                float maskAlpha = maskWeight(maskTexture.read(gid), params.maskMode);
                dest.write(blendMaskedPixel(base, top, maskAlpha,
                                            params.opacity, params.blendMode, params.maskMode), at);
            }

            // ============================================================
            // Blend region shader (in-place, sub-region only)
            // ============================================================

            struct BlendRegionParams {
                int blendMode;
                float opacity;
                int width;
                int height;
                int originX;
                int originY;
            };

            kernel void blendTexturesRegion(
                texture2d<float, access::read_write> dest [[texture(0)]],
                texture2d<float, access::read> baseTexture [[texture(1)]],
                texture2d<float, access::read> topTexture [[texture(2)]],
                constant BlendRegionParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                uint2 pixel = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                if (pixel.x >= uint(params.width) || pixel.y >= uint(params.height)) return;

                float4 base = baseTexture.read(pixel);
                float4 top = topTexture.read(pixel);

                // Scale all channels by opacity (premultiplied: RGB and A scale together)
                top *= params.opacity;

                float4 result;
                if (params.blendMode == 0) {
                    // Normal: premultiplied Porter-Duff over
                    float3 outRGB = top.rgb + base.rgb * (1.0 - top.a);
                    float outA = top.a + base.a * (1.0 - top.a);
                    result = float4(outRGB, outA);
                } else if (params.blendMode == 6) {
                    // Erase: scale all channels by (1 - top.a)
                    result = base * (1.0 - top.a);
                } else {
                    float3 trueBase = base.a > 0.001 ? base.rgb / base.a : float3(0.0);
                    float3 trueTop = top.a > 0.001 ? top.rgb / top.a : float3(0.0);
                    float3 blended = applyBlendMode(trueBase, trueTop, params.blendMode);

                    // W3C source-over composite: where base is transparent,
                    // source color comes through un-blended. Mirrors the
                    // fix in `blendTextures`. Without this, multiply (etc)
                    // on a transparent canvas yields black-with-stamp-alpha
                    // instead of the source color.
                    float3 compositedBlend = trueTop * (1.0 - base.a) + blended * base.a;
                    float outA = top.a + base.a * (1.0 - top.a);
                    float3 outRGB = compositedBlend * top.a + base.rgb * (1.0 - top.a);
                    result = float4(outRGB, outA);
                }

                dest.write(result, pixel);
            }

            // ============================================================
            // Composite layers shader (#199 step 3)
            //
            // One-shot N-layer compositor. Replaces the JS-side per-layer
            // blendTextures loop with a single dispatch. Layer entries are
            // bottom-to-top and use the SAME blend math as `blendTextures`
            // for byte-identical parity. Cap: 16 layers per call; caller
            // chunks above that.
            // ============================================================

            struct CompositeLayersLayerParam {
                float opacity;
                int   blendMode;
                int   clippingMask;  // 0 or 1
                int   clipBaseIdx;   // -1 unless clippingMask
            };

            struct CompositeLayersParams {
                int layerCount;
                int width;
                int height;
                int _pad;
                // Region clip (#215). regionW/regionH > 0 ⇒ kernel writes
                // only pixels inside [regionX, regionX+regionW) × [regionY,
                // regionY+regionH). When the dispatch grid matches the
                // region size, gid is region-local; the kernel offsets to
                // absolute pixel coords before reading layers / writing
                // output. Full-canvas mode passes (0,0,width,height) and
                // the absolute pixel equals gid (byte-identical to today).
                int regionX;
                int regionY;
                int regionW;
                int regionH;
                CompositeLayersLayerParam layers[16];
            };

            kernel void compositeLayers(
                texture2d<float, access::write> output [[texture(0)]],
                array<texture2d<float, access::read>, 16> layerTex [[texture(1)]],
                constant CompositeLayersParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                // Drop fringe threads from the threadgroup grid (region
                // size is rarely a multiple of 16).
                if (gid.x >= uint(params.regionW) || gid.y >= uint(params.regionH)) return;

                // Map region-local gid to absolute pixel for reads/writes.
                uint2 pix = uint2(uint(params.regionX) + gid.x,
                                  uint(params.regionY) + gid.y);
                if (pix.x >= uint(params.width) || pix.y >= uint(params.height)) return;

                // Start from fully transparent base (composite is in premul).
                float4 acc = float4(0.0);

                for (int i = 0; i < params.layerCount; ++i) {
                    CompositeLayersLayerParam lp = params.layers[i];
                    float4 top = layerTex[i].read(pix);
                    // Opacity scales premul channels uniformly.
                    top *= lp.opacity;

                    // Clipping mask: attenuate top by alpha of layers[clipBaseIdx].
                    if (lp.clippingMask != 0
                        && lp.clipBaseIdx >= 0
                        && lp.clipBaseIdx < params.layerCount) {
                        float maskA = layerTex[lp.clipBaseIdx].read(pix).a;
                        top *= maskA;
                    }

                    // Composite top onto acc using lp.blendMode. Math mirrors
                    // the per-pass blendTextures kernel for parity.
                    float4 base = acc;
                    if (lp.blendMode == 0) {
                        // Normal: premultiplied Porter-Duff over
                        float3 outRGB = top.rgb + base.rgb * (1.0 - top.a);
                        float outA = top.a + base.a * (1.0 - top.a);
                        acc = float4(outRGB, outA);
                    } else if (lp.blendMode == 6) {
                        // Erase: scale all channels by (1 - top.a)
                        acc = base * (1.0 - top.a);
                    } else {
                        float3 trueBase = base.a > 0.001 ? base.rgb / base.a : float3(0.0);
                        float3 trueTop = top.a > 0.001 ? top.rgb / top.a : float3(0.0);
                        float3 blended = applyBlendMode(trueBase, trueTop, lp.blendMode);
                        // W3C source-over fallback for transparent base.
                        float3 compositedBlend = trueTop * (1.0 - base.a) + blended * base.a;
                        float outA = top.a + base.a * (1.0 - top.a);
                        float3 outRGB = compositedBlend * top.a + base.rgb * (1.0 - top.a);
                        acc = float4(outRGB, outA);
                    }
                }

                output.write(acc, pix);
            }

            // ============================================================
            // Blit shaders (Phase 5 — lasso pixel translation)
            //
            // Unlike blendTexturesRegion (base/top/dest must be same size),
            // these primitives accept independent src and dst rects so a
            // smaller piece can blit into a larger canvas at any offset.
            // All three are in-place ops on `dest` and follow the same
            // blend-mode dispatch as the existing blend kernels.
            // ============================================================

            struct BlitParams {
                int dstX, dstY;     // dst-rect top-left in dest pixels
                int srcX, srcY;     // src-rect top-left in src pixels
                int w, h;           // rect dimensions (clamped before dispatch)
                int blendMode;
                float opacity;
            };

            kernel void blitTexture(
                texture2d<float, access::read_write> dest [[texture(0)]],
                texture2d<float, access::read> src [[texture(1)]],
                constant BlitParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.w) || gid.y >= uint(params.h)) return;

                uint2 dstPixel = uint2(uint(params.dstX) + gid.x, uint(params.dstY) + gid.y);
                uint2 srcPixel = uint2(uint(params.srcX) + gid.x, uint(params.srcY) + gid.y);

                float4 base = dest.read(dstPixel);
                float4 top = src.read(srcPixel);
                top *= params.opacity;

                float4 result;
                if (params.blendMode == 0) {
                    float3 outRGB = top.rgb + base.rgb * (1.0 - top.a);
                    float outA = top.a + base.a * (1.0 - top.a);
                    result = float4(outRGB, outA);
                } else if (params.blendMode == 6) {
                    result = base * (1.0 - top.a);
                } else {
                    float3 trueBase = base.a > 0.001 ? base.rgb / base.a : float3(0.0);
                    float3 trueTop = top.a > 0.001 ? top.rgb / top.a : float3(0.0);
                    float3 blended = applyBlendMode(trueBase, trueTop, params.blendMode);
                    // W3C source-over fallback for transparent base. See
                    // `blendTextures` for the full rationale.
                    float3 compositedBlend = trueTop * (1.0 - base.a) + blended * base.a;
                    float outA = top.a + base.a * (1.0 - top.a);
                    float3 outRGB = compositedBlend * top.a + base.rgb * (1.0 - top.a);
                    result = float4(outRGB, outA);
                }

                dest.write(result, dstPixel);
            }

            // Same as blitTexture but pre-multiplies the source's alpha by
            // the mask sampled at the SAME source pixel. Used by the lasso
            // lift step to extract (source × per-node-mask) into a piece.
            kernel void blitTextureMasked(
                texture2d<float, access::read_write> dest [[texture(0)]],
                texture2d<float, access::read> src [[texture(1)]],
                texture2d<float, access::read> mask [[texture(2)]],
                constant BlitParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.w) || gid.y >= uint(params.h)) return;

                uint2 dstPixel = uint2(uint(params.dstX) + gid.x, uint(params.dstY) + gid.y);
                uint2 srcPixel = uint2(uint(params.srcX) + gid.x, uint(params.srcY) + gid.y);

                float4 base = dest.read(dstPixel);
                float4 top = src.read(srcPixel);
                float maskAlpha = mask.read(srcPixel).a;
                top *= maskAlpha * params.opacity;

                float4 result;
                if (params.blendMode == 0) {
                    float3 outRGB = top.rgb + base.rgb * (1.0 - top.a);
                    float outA = top.a + base.a * (1.0 - top.a);
                    result = float4(outRGB, outA);
                } else if (params.blendMode == 6) {
                    result = base * (1.0 - top.a);
                } else {
                    float3 trueBase = base.a > 0.001 ? base.rgb / base.a : float3(0.0);
                    float3 trueTop = top.a > 0.001 ? top.rgb / top.a : float3(0.0);
                    float3 blended = applyBlendMode(trueBase, trueTop, params.blendMode);
                    // W3C source-over fallback for transparent base.
                    float3 compositedBlend = trueTop * (1.0 - base.a) + blended * base.a;
                    float outA = top.a + base.a * (1.0 - top.a);
                    float3 outRGB = compositedBlend * top.a + base.rgb * (1.0 - top.a);
                    result = float4(outRGB, outA);
                }

                dest.write(result, dstPixel);
            }

            // Affine src → dst-rect blit. Renders the entire `src` texture
            // into the (dstW × dstH) rect at (dstX, dstY) on `dest`, with a
            // uniform scale + rotation applied around the dst-rect centre.
            // Used by the lasso commit step when the source node is rotated.
            // Sample with linear filtering so rotated edges aren't aliased.
            //
            // `centreX/Y` is the LOGICAL centre of the dst rect in dest-texture
            // pixel coords — kept separate from `dstX/Y/W/H` because the host
            // clamps the dispatched region to dest bounds, but the affine
            // sampling must still pivot around the unclamped rect centre or
            // sampling drifts when the rect overflows dest.
            struct BlitAffineParams {
                int dstX, dstY;        // dispatched dst-rect top-left (clamped to dest)
                int dstW, dstH;        // dispatched dst-rect dimensions (clamped to dest)
                int srcW, srcH;        // src texture dimensions
                float centreX, centreY; // LOGICAL (unclamped) centre in dest texture coords
                // Per-axis src→dst sampling rates. Forward transform applies
                // SCALE first (per-axis around src centre), then ROTATION
                // around dst centre — so the inverse here applies rotation^-1
                // first, then divides by the per-axis scale.
                // Uniform callers pass scaleX == scaleY (e.g., V-drag commit
                // and rotated-source-with-uniform-user-scale).
                float scaleX;
                float scaleY;
                float rotation;        // radians, applied around dst-rect centre
                int blendMode;
                float opacity;
                int useClip;           // 1: scale by clip (dest-sized) at the dst pixel
            };

            kernel void blitTextureAffine(
                texture2d<float, access::read_write> dest [[texture(0)]],
                texture2d<float, access::sample> src [[texture(1)]],
                texture2d<float, access::read> clip [[texture(2)]],
                constant BlitAffineParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.dstW) || gid.y >= uint(params.dstH)) return;

                uint2 dstPixel = uint2(uint(params.dstX) + gid.x, uint(params.dstY) + gid.y);

                // 4× rotated-grid supersample. Each dst pixel is sampled at
                // 4 sub-pixel offsets; accumulating bilinear samples + a hard
                // inside/outside test per tap gives MSAA-equivalent edge
                // quality at ~4× the texture-sampling cost. The averaged
                // result naturally handles partial coverage at edges (1/4,
                // 2/4, 3/4 hits → corresponding alpha attenuation) without
                // an explicit smoothstep band.
                //
                // Sample positions: rotated grid (one sample per row + per
                // column of the 4×4 sub-pixel matrix) — minimises horizontal
                // / vertical edge aliasing relative to a 2×2 ordered grid.
                const float2 offsets[4] = {
                    float2(0.125, 0.375),
                    float2(0.625, 0.125),
                    float2(0.875, 0.625),
                    float2(0.375, 0.875),
                };

                float cosR = cos(-params.rotation);
                float sinR = sin(-params.rotation);
                float2 srcCentre = float2(float(params.srcW), float(params.srcH)) * 0.5;
                float2 srcDims = float2(float(params.srcW), float(params.srcH));

                constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::linear);

                float4 accum = float4(0.0);
                int hits = 0;
                for (int i = 0; i < 4; i++) {
                    float2 dstSample = float2(float(dstPixel.x) + offsets[i].x,
                                              float(dstPixel.y) + offsets[i].y);
                    float2 dstLocal = dstSample - float2(params.centreX, params.centreY);
                    float2 unrotated = float2(
                        dstLocal.x * cosR - dstLocal.y * sinR,
                        dstLocal.x * sinR + dstLocal.y * cosR
                    );
                    // Signed scale: a negative axis mirrors the piece
                    // (Free Transform Flip); only the magnitude is floored.
                    float2 srcLocal = float2(
                        unrotated.x / (abs(params.scaleX) < 1e-6 ? 1e-6 : params.scaleX),
                        unrotated.y / (abs(params.scaleY) < 1e-6 ? 1e-6 : params.scaleY)
                    );
                    float2 srcPx = srcLocal + srcCentre;

                    // Hard inside/outside: per-tap binary coverage. The
                    // 4-tap average produces smooth coverage at edges.
                    if (srcPx.x < 0.0 || srcPx.x > srcDims.x ||
                        srcPx.y < 0.0 || srcPx.y > srcDims.y) continue;

                    float2 srcUV = srcPx / srcDims;
                    accum += src.sample(s, clamp(srcUV, 0.0, 1.0));
                    hits++;
                }

                if (hits == 0) return;

                // Average over the 4 nominal samples (skipped taps contribute
                // 0). For uniform interior all 4 taps fire, giving the full
                // sample value; at edges only some fire, producing alpha
                // attenuation = hits/4 — exactly the coverage we want.
                float4 top = accum * 0.25;
                // The clip as applyMask reads it, in float: a clipped
                // fillRect in one call, no 8-bit store between (#1078).
                if (params.useClip != 0) {
                    float4 c = clip.read(dstPixel);
                    float3 tc = c.a > 0.001 ? c.rgb / c.a : float3(0.0);
                    top *= (0.299 * tc.r + 0.587 * tc.g + 0.114 * tc.b) * c.a;
                }
                top *= params.opacity;

                float4 base = dest.read(dstPixel);
                float4 result;
                if (params.blendMode == 0) {
                    float3 outRGB = top.rgb + base.rgb * (1.0 - top.a);
                    float outA = top.a + base.a * (1.0 - top.a);
                    result = float4(outRGB, outA);
                } else if (params.blendMode == 6) {
                    result = base * (1.0 - top.a);
                } else {
                    float3 trueBase = base.a > 0.001 ? base.rgb / base.a : float3(0.0);
                    float3 trueTop = top.a > 0.001 ? top.rgb / top.a : float3(0.0);
                    float3 blended = applyBlendMode(trueBase, trueTop, params.blendMode);
                    // W3C source-over fallback for transparent base.
                    float3 compositedBlend = trueTop * (1.0 - base.a) + blended * base.a;
                    float outA = top.a + base.a * (1.0 - top.a);
                    float3 outRGB = compositedBlend * top.a + base.rgb * (1.0 - top.a);
                    result = float4(outRGB, outA);
                }

                dest.write(result, dstPixel);
            }

            // ============================================================
            // Blur shader
            // ============================================================

            struct BlurParams {
                float radius;
                int quality;
                int width;
                int height;
            };

            kernel void gaussianBlur(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant BlurParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float sigma = max(params.radius / 3.0f, 0.1f);
                int halfSize = int(ceil(params.radius));
                halfSize = clamp(halfSize, 1, 512);

                // Adaptive stepping for large radii to maintain performance
                int step;
                if (params.quality == 0) step = max(halfSize / 8, 1);
                else if (params.quality == 1) step = max(halfSize / 16, 1);
                else step = max(halfSize / 32, 1);  // Even high quality uses stepping for very large radii

                float4 sum = float4(0.0);
                float weightSum = 0.0;

                for (int dy = -halfSize; dy <= halfSize; dy += step) {
                    for (int dx = -halfSize; dx <= halfSize; dx += step) {
                        int2 samplePos = int2(gid) + int2(dx, dy);
                        samplePos = clamp(samplePos, int2(0), int2(params.width - 1, params.height - 1));

                        float dist2 = float(dx * dx + dy * dy);
                        float weight = exp(-dist2 / (2.0 * sigma * sigma));

                        sum += input.read(uint2(samplePos)) * weight;
                        weightSum += weight;
                    }
                }

                output.write(sum / weightSum, gid);
            }

            // ============================================================
            // Sharpen shader
            // ============================================================

            struct SharpenParams {
                float amount;
                float radius;
                int width;
                int height;
                int direction;   // 0 = horizontal blur, 1 = vertical + combine
                int wrap;        // Sharpen's Edges: 0 clamps at the image edge, 1 wraps round
                int _pad1;
                int _pad2;
            };

            // SEPARABLE unsharp mask (#571, made separable 2026-08-22).
            //
            // Radius drives the kernel EXTENT, not just the weights (#571). It
            // used to shape a Gaussian inside a hardcoded 3x3 window, so the
            // whole 0.1-5 slider moved the output by at most 3 levels out of
            // 255 and radius 3 and 5 were bit-identical: past sigma ~1.5 all
            // nine weights converge and it degenerates into a fixed 3x3 box.
            //
            // #571 then capped the host clamp at 5 while the node's slider went
            // to 16, so radius 6..16 was still dead - the dead zone moved
            // rather than closing. Lifting the clamp to 16 on a 2D gather would
            // have meant 33x33 = 1089 taps per pixel on a slider-drag path, so
            // the low-pass is now two 1D passes: 66 taps at the same radius.
            // The Gaussian factorises exactly and clamp-to-edge is per-axis, so
            // this is identical maths, not an approximation.
            //
            // Pass 0 blurs along x into an intermediate. Pass 1 blurs that
            // along y and combines against the ORIGINAL, bound at texture(2).
            kernel void unsharpMask(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                texture2d<float, access::read> original [[texture(2)]],
                constant SharpenParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float sigma = max(params.radius, 0.1f);
                int halfSize = clamp(int(ceil(params.radius)), 1, 16);

                float4 sum = float4(0.0);
                float weightSum = 0.0;

                for (int d = -halfSize; d <= halfSize; d++) {
                    int2 off = params.direction == 0 ? int2(d, 0) : int2(0, d);
                    int2 samplePos = int2(gid) + off;
                    samplePos = params.wrap != 0
                        ? ((samplePos % int2(params.width, params.height)) + int2(params.width, params.height)) % int2(params.width, params.height)
                        : clamp(samplePos, int2(0), int2(params.width - 1, params.height - 1));

                    float weight = exp(-float(d * d) / (2.0 * sigma * sigma));
                    sum += input.read(uint2(samplePos)) * weight;
                    weightSum += weight;
                }

                float4 blurred = sum / weightSum;

                if (params.direction == 0) {
                    output.write(blurred, gid);
                    return;
                }

                float4 center = original.read(gid);
                float4 result = center + params.amount * (center - blurred);
                result = clamp(result, 0.0, 1.0);
                result.a = center.a;
                // Premultiplied input: unsharp can push RGB above alpha, which
                // paints as a bright fringe on semi-transparent edges. Clamp
                // the colour to the alpha it is premultiplied against.
                result.rgb = min(result.rgb, float3(result.a));

                output.write(result, gid);
            }

            // ============================================================
            // Color adjust shader
            // ============================================================

            struct ColorParams {
                float brightness;
                float contrast;
                float saturation;
                float hue;
                int width;
                int height;
            };

            float3 rgb2hsl(float3 c) {
                float maxC = max(max(c.r, c.g), c.b);
                float minC = min(min(c.r, c.g), c.b);
                float l = (maxC + minC) / 2.0;

                if (maxC == minC) {
                    return float3(0.0, 0.0, l);
                }

                float d = maxC - minC;
                float s = l > 0.5 ? d / (2.0 - maxC - minC) : d / (maxC + minC);

                float h;
                if (maxC == c.r) {
                    h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
                } else if (maxC == c.g) {
                    h = (c.b - c.r) / d + 2.0;
                } else {
                    h = (c.r - c.g) / d + 4.0;
                }
                h /= 6.0;

                return float3(h, s, l);
            }

            float hue2rgb(float p, float q, float t) {
                if (t < 0.0) t += 1.0;
                if (t > 1.0) t -= 1.0;
                if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
                if (t < 1.0/2.0) return q;
                if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
                return p;
            }

            float3 hsl2rgb(float3 hsl) {
                if (hsl.y == 0.0) {
                    return float3(hsl.z);
                }

                float q = hsl.z < 0.5 ? hsl.z * (1.0 + hsl.y) : hsl.z + hsl.y - hsl.z * hsl.y;
                float p = 2.0 * hsl.z - q;

                return float3(
                    hue2rgb(p, q, hsl.x + 1.0/3.0),
                    hue2rgb(p, q, hsl.x),
                    hue2rgb(p, q, hsl.x - 1.0/3.0)
                );
            }

            kernel void colorAdjust(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant ColorParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 pixel = input.read(gid);
                // Unpack premultiplied to straight for color adjustment
                float3 color = pixel.a > 0.001 ? pixel.rgb / pixel.a : float3(0.0);

                color += params.brightness;
                color = (color - 0.5) * params.contrast + 0.5;

                float3 hsl = rgb2hsl(clamp(color, 0.0, 1.0));

                hsl.x = fract(hsl.x + params.hue / 360.0);  // any number of turns (#1199)

                hsl.y *= params.saturation;
                hsl.y = clamp(hsl.y, 0.0, 1.0);

                color = hsl2rgb(hsl);
                color = clamp(color, 0.0, 1.0);

                // Repack to premultiplied
                output.write(float4(color * pixel.a, pixel.a), gid);
            }

            // ============================================================
            // Transform shader
            // ============================================================

            struct TransformParams {
                float translateX;
                float translateY;
                float scale;
                float rotation;
                int flipX;
                int flipY;
                int width;
                int height;
            };

            kernel void transformTexture(
                texture2d<float, access::sample> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant TransformParams& params [[buffer(0)]],
                sampler texSampler [[sampler(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                // +0.5 = sample pixel centers; corner sampling attenuates identity under bilinear + clamp-to-zero (#239).
                float2 uv = (float2(gid) + 0.5) / float2(params.width, params.height);

                uv -= 0.5;

                if (params.flipX) uv.x = -uv.x;
                if (params.flipY) uv.y = -uv.y;

                // Rotate in ASPECT-CORRECTED space: normalized UV is
                // anisotropic on non-square images, so a raw UV rotation
                // squishes the content (#508 gizmo made this visible).
                // Identity for square images, so the recorded parity
                // baselines (all square fixtures) stay byte-valid.
                float aspect = float(params.width) / float(params.height);
                uv.x *= aspect;

                float cosR = cos(-params.rotation);
                float sinR = sin(-params.rotation);
                float2 rotated = float2(
                    uv.x * cosR - uv.y * sinR,
                    uv.x * sinR + uv.y * cosR
                );

                rotated /= params.scale;
                rotated.x /= aspect;

                rotated.x -= params.translateX / float(params.width);
                rotated.y -= params.translateY / float(params.height);

                rotated += 0.5;

                float4 color;
                if (rotated.x < 0.0 || rotated.x > 1.0 || rotated.y < 0.0 || rotated.y > 1.0) {
                    color = float4(0.0);
                } else {
                    color = input.sample(texSampler, rotated);
                }

                output.write(color, gid);
            }

            // ============================================================
            // Levels shader
            // ============================================================

            struct LevelsParams {
                float inputBlack;
                float inputWhite;
                float gamma;
                float outputBlack;
                float outputWhite;
                int width;
                int height;
            };

            kernel void applyLevels(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant LevelsParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 pixel = input.read(gid);

                float inBlack = params.inputBlack;
                float inWhite = params.inputWhite;
                float outBlack = params.outputBlack;
                float outWhite = params.outputWhite;

                float inRange = max(inWhite - inBlack, 0.001);

                // Unpack premultiplied to straight for levels adjustment
                float3 color = pixel.a > 0.001 ? pixel.rgb / pixel.a : float3(0.0);

                color = (color - inBlack) / inRange;
                color = clamp(color, 0.0, 1.0);

                color = pow(color, float3(1.0 / params.gamma));

                color = color * (outWhite - outBlack) + outBlack;
                color = clamp(color, 0.0, 1.0);

                // Repack to premultiplied
                output.write(float4(color * pixel.a, pixel.a), gid);
            }

            // ============================================================
            // Mask shader
            // ============================================================

            struct MaskParams {
                int width;
                int height;
                int invert;
                // Where the mask sits relative to the dispatch (#638), as an
                // offset plus a scale on the normalised coordinate. The default
                // (0, 0, 1, 1) stretches the mask across the whole dispatch,
                // which is what ApplyMask wants, and reads it in integers
                // (#1076): floor(g * maskW / W). The float round trip
                // g / W * maskW can land just below g for a same-size mask and
                // read the pixel to its left (7 columns at W = 49 on the GPU).
                // A compositing layer whose bounds were CLAMPED to the viewport
                // passes the mapping for its UNCLAMPED rect instead, so the mask
                // stays on the geometry instead of stretching into the clamp.
                float u0;
                float v0;
                float uScale;
                float vScale;
            };

            kernel void applyMask(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::read> maskTex [[texture(1)]],
                texture2d<float, access::write> output [[texture(2)]],
                constant MaskParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 pixel = input.read(gid);

                uint2 maskCoord;
                if (params.u0 == 0.0 && params.v0 == 0.0 && params.uScale == 1.0 && params.vScale == 1.0) {
                    maskCoord = uint2(gid.x * maskTex.get_width() / uint(params.width),
                                      gid.y * maskTex.get_height() / uint(params.height));
                } else {
                    float mu = clamp(params.u0 + (float(gid.x) / float(params.width)) * params.uScale, 0.0, 1.0);
                    float mv = clamp(params.v0 + (float(gid.y) / float(params.height)) * params.vScale, 0.0, 1.0);
                    maskCoord = uint2(
                        min(uint(mu * float(maskTex.get_width())), maskTex.get_width() - 1),
                        min(uint(mv * float(maskTex.get_height())), maskTex.get_height() - 1)
                    );
                }
                float4 maskPixel = maskTex.read(maskCoord);

                // Unpack mask to true colors for correct luminance
                float3 trueMask = maskPixel.a > 0.001 ? maskPixel.rgb / maskPixel.a : float3(0.0);
                float luminance = 0.299 * trueMask.r + 0.587 * trueMask.g + 0.114 * trueMask.b;

                luminance *= maskPixel.a;

                if (params.invert != 0) {
                    luminance = 1.0 - luminance;
                }

                // Scale all premultiplied channels by mask
                output.write(pixel * luminance, gid);
            }

            // ============================================================
            // Composite shader
            // ============================================================

            struct CompositeParams {
                int width;
                int height;
            };

            kernel void applyComposite(
                texture2d<float, access::read> base [[texture(0)]],
                texture2d<float, access::read> overlay [[texture(1)]],
                texture2d<float, access::write> output [[texture(2)]],
                constant CompositeParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 basePixel = base.read(gid);

                // In integers (#1076): the float round trip read a same-size
                // overlay one pixel to the left at some widths.
                uint2 overlayCoord = uint2(
                    gid.x * overlay.get_width() / uint(params.width),
                    gid.y * overlay.get_height() / uint(params.height)
                );
                float4 overlayPixel = overlay.read(overlayCoord);

                // Premultiplied Porter-Duff over
                float3 outColor = overlayPixel.rgb + basePixel.rgb * (1.0 - overlayPixel.a);
                float outAlpha = overlayPixel.a + basePixel.a * (1.0 - overlayPixel.a);

                output.write(float4(outColor, outAlpha), gid);
            }

            // ============================================================
            // Invert shader
            // ============================================================

            struct InvertParams {
                int width;
                int height;
                int channels; // 0=RGB, 1=R, 2=G, 3=B
            };

            kernel void applyInvert(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant InvertParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 pixel = input.read(gid);

                // Unpack premultiplied to straight
                float3 color = pixel.a > 0.001 ? pixel.rgb / pixel.a : float3(0.0);

                if (params.channels == 0) {
                    // RGB
                    color = 1.0 - color;
                } else if (params.channels == 1) {
                    color.r = 1.0 - color.r;
                } else if (params.channels == 2) {
                    color.g = 1.0 - color.g;
                } else if (params.channels == 3) {
                    color.b = 1.0 - color.b;
                }

                // Repack to premultiplied
                output.write(float4(color * pixel.a, pixel.a), gid);
            }

            // ============================================================
            // Threshold shader
            // ============================================================

            struct ThresholdParams {
                float threshold;
                float smoothness;
                int width;
                int height;
            };

            kernel void applyThreshold(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant ThresholdParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 pixel = input.read(gid);

                // Unpack premultiplied to straight
                float3 color = pixel.a > 0.001 ? pixel.rgb / pixel.a : float3(0.0);

                // Luminance
                float lum = 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;

                float value;
                if (params.smoothness > 0.0001) {
                    // Smooth (anti-aliased) threshold via smoothstep
                    float edge0 = params.threshold - params.smoothness;
                    float edge1 = params.threshold + params.smoothness;
                    value = smoothstep(edge0, edge1, lum);
                } else {
                    // Hard threshold
                    value = lum >= params.threshold ? 1.0 : 0.0;
                }

                // Repack to premultiplied
                output.write(float4(float3(value) * pixel.a, pixel.a), gid);
            }

            // ============================================================
            // Crop shader
            // ============================================================

            struct CropParams {
                int srcWidth;
                int srcHeight;
                int srcX;
                int srcY;
                int dstWidth;
                int dstHeight;
            };

            kernel void applyCrop(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant CropParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.dstWidth) || gid.y >= uint(params.dstHeight)) return;

                uint2 srcCoord = uint2(
                    min(uint(params.srcX) + gid.x, uint(params.srcWidth - 1)),
                    min(uint(params.srcY) + gid.y, uint(params.srcHeight - 1))
                );

                output.write(input.read(srcCoord), gid);
            }

            // ============================================================
            // Crop/Extend shader — places source at offset in output,
            // fills remaining area with transparent black
            // ============================================================

            struct CropExtendParams {
                int srcWidth;
                int srcHeight;
                int dstWidth;
                int dstHeight;
                int offsetX;  // Where source left edge sits in output
                int offsetY;  // Where source top edge sits in output
            };

            kernel void cropExtendTexture(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant CropExtendParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.dstWidth) || gid.y >= uint(params.dstHeight)) return;

                int srcX = int(gid.x) - params.offsetX;
                int srcY = int(gid.y) - params.offsetY;

                if (srcX >= 0 && srcX < params.srcWidth && srcY >= 0 && srcY < params.srcHeight) {
                    output.write(input.read(uint2(srcX, srcY)), gid);
                } else {
                    output.write(float4(0.0, 0.0, 0.0, 0.0), gid);
                }
            }

            // ============================================================
            // SDF Shape kernel
            // ============================================================

            struct SDFShapeParams {
                int width;
                int height;
                int shapeType;
                int pad0;
                float size;
                float edgeBand;
                float rotation;
                float offsetX;
                float offsetY;
                float paramA;
                float paramB;
                float paramC;
                float paramD;
                float stretch;   // #1213: 1 = per-axis shape space (old boards)
                float pad2;
                float pad3;
                float4 fillColor;
                float4 edgeColor;
                float4 bgColor;
            };

            // --- SDF primitives (Inigo Quilez) ---

            float sdCircle_f(float2 p, float r) {
                return length(p) - r;
            }

            float sdBox_f(float2 p, float2 b) {
                float2 d = abs(p) - b;
                return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
            }

            float sdRoundedBox_f(float2 p, float2 b, float r) {
                float cr = min(r, min(b.x, b.y));
                float2 d = abs(p) - b + cr;
                return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - cr;
            }

            float sdEllipse_f(float2 p, float2 ab) {
                // Handle near-circular case to avoid division by zero
                float ratio = abs(ab.x - ab.y) / max(ab.x, max(ab.y, 1e-10));
                if (ratio < 0.001) {
                    float r = (ab.x + ab.y) * 0.5;
                    return length(p) - r;
                }

                float2 pa = abs(p);
                if (pa.x > pa.y) { pa = pa.yx; ab = ab.yx; }
                float l = ab.y * ab.y - ab.x * ab.x;
                float m = ab.x * pa.x / l;
                float m2 = m * m;
                float n = ab.y * pa.y / l;
                float n2 = n * n;
                float c = (m2 + n2 - 1.0) / 3.0;
                float c3 = c * c * c;
                float q = c3 + m2 * n2 * 2.0;
                float d = c3 + m2 * n2;
                float g = m + m * n2;
                float co;
                if (d < 0.0) {
                    float h = acos(q / c3) / 3.0;
                    float s = cos(h);
                    float t = sin(h) * sqrt(3.0);
                    float rx = sqrt(-c * (s + t + 2.0) + m2);
                    float ry = sqrt(-c * (s - t + 2.0) + m2);
                    co = (ry + sign(l) * rx + abs(g) / (rx * ry) - m) / 2.0;
                } else {
                    float h = 2.0 * m * n * sqrt(d);
                    float s = sign(q + h) * pow(abs(q + h), 1.0 / 3.0);
                    float u = sign(q - h) * pow(abs(q - h), 1.0 / 3.0);
                    float rx = -s - u - c * 4.0 + 2.0 * m2;
                    float ry = (s - u) * sqrt(3.0);
                    float rm = sqrt(rx * rx + ry * ry);
                    co = (ry / sqrt(rm - rx) + 2.0 * g / rm - m) / 2.0;
                }
                float2 r2 = ab * float2(co, sqrt(1.0 - co * co));
                return length(r2 - pa) * sign(pa.y - r2.y);
            }

            float sdCapsule_f(float2 p, float length, float radius) {
                // Horizontal capsule centered at origin
                float halfLen = length * 0.5;
                float qx = abs(p.x) - max(0.0, halfLen);
                return sqrt(max(0.0, qx) * max(0.0, qx) + p.y * p.y) - radius;
            }

            float sdRhombus_f(float2 p, float2 b) {
                float2 q = abs(p);
                float h = clamp((-2.0 * dot(q, b) + dot(b, b)) / dot(b, b), -1.0, 1.0);
                float d = length(q - 0.5 * b * float2(1.0 - h, 1.0 + h));
                return d * sign(q.x * b.y + q.y * b.x - b.x * b.y);
            }

            float sdEquilateralTriangle_f(float2 p, float r) {
                const float k = sqrt(3.0);
                float2 q = float2(abs(p.x) - r, p.y + r / k);
                if (q.x + k * q.y > 0.0) q = float2(q.x - k * q.y, -k * q.x - q.y) / 2.0;
                q.x -= clamp(q.x, -2.0 * r, 0.0);
                return -length(q) * sign(q.y);
            }

            float sdIsoscelesTriangle_f(float2 p, float2 q_param) {
                float2 pa = abs(p);
                pa.y += q_param.y * 0.5;
                float hw = q_param.x * 0.5;
                float2 a = pa - float2(hw, 0.0);
                float2 b_vec = float2(-hw, q_param.y);
                float2 ba = b_vec - float2(hw, 0.0);
                float t = clamp(dot(a, ba) / dot(ba, ba), 0.0, 1.0);
                float2 cp = float2(hw, 0.0) + ba * t - pa;
                float2 bp = float2(clamp(pa.x, -hw, hw) - pa.x, -pa.y + q_param.y * 0.5);
                float d1 = dot(cp, cp);
                float d2 = dot(bp, bp);
                float s = max(-(pa.y * hw - pa.x * q_param.y), pa.y - q_param.y * 0.5);
                return (s < 0.0 ? -1.0 : 1.0) * sqrt(min(d1, d2));
            }

            float sdPentagon_f(float2 p, float r) {
                // IQ's pentagon SDF using k-vector folding
                const float3 k = float3(0.809016994, 0.587785252, 0.726542528);
                p.x = abs(p.x);
                // First fold
                p -= 2.0 * min(dot(float2(-k.x, k.y), p), 0.0) * float2(-k.x, k.y);
                // Second fold
                p -= 2.0 * min(dot(float2(k.x, k.y), p), 0.0) * float2(k.x, k.y);
                // Distance to edge
                p -= float2(clamp(p.x, -r * k.z, r * k.z), r);
                return length(p) * sign(p.y);
            }

            float sdHexagon_f(float2 p, float r) {
                // IQ's hexagon SDF using k-vector folding
                const float3 k = float3(-0.866025404, 0.5, 0.577350269);
                p = abs(p);
                // Fold
                p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
                // Distance to edge
                p -= float2(clamp(p.x, -k.z * r, k.z * r), r);
                return length(p) * sign(p.y);
            }

            float sdOctagon_f(float2 p, float r) {
                // IQ's octagon SDF using k-vector folding
                const float3 k = float3(-0.9238795325, 0.3826834323, 0.4142135623);
                p = abs(p);
                // First fold
                p -= 2.0 * min(dot(float2(k.x, k.y), p), 0.0) * float2(k.x, k.y);
                // Second fold
                p -= 2.0 * min(dot(float2(-k.x, k.y), p), 0.0) * float2(-k.x, k.y);
                // Distance to edge
                p -= float2(clamp(p.x, -k.z * r, k.z * r), r);
                return length(p) * sign(p.y);
            }

            float sdPie_f(float2 p, float angle, float r) {
                // Handle boundary cases
                if (angle <= 0.001) {
                    // Angle ~0: nothing visible, return large positive distance
                    return length(p) + r;
                }
                if (angle >= M_PI_F * 2.0 - 0.001) {
                    // Angle ~360: full circle
                    return length(p) - r;
                }
                float ha = angle * 0.5;
                float2 sc = float2(sin(ha), cos(ha));
                float2 q = float2(abs(p.x), p.y);
                float l = length(q) - r;
                float m = length(q - sc * clamp(dot(q, sc), 0.0, r));
                return max(l, m * sign(sc.y * q.x - sc.x * q.y));
            }

            // Pie, Arc and Ring all sweep `angle` radians centred on +y (#719). Arc is
            // IQ's capped arc: the band inside the wedge, round caps at its two ends.
            float sdArc_f(float2 p, float angle, float r, float w) {
                float ha = angle * 0.5;
                float2 sc = float2(sin(ha), cos(ha));
                float2 q = float2(abs(p.x), p.y);
                if (sc.y * q.x > sc.x * q.y) {
                    return length(q - sc * r) - w * 0.5;
                }
                return abs(length(q) - r) - w * 0.5;
            }

            // Ring: the annulus cut flat to the wedge (no caps).
            float sdRing_f(float2 p, float angle, float r, float w) {
                if (angle >= M_PI_F * 2.0) {
                    return abs(length(p) - r) - w * 0.5;
                }
                if (angle <= 0.001) {
                    return length(p) + r;
                }
                float ha = angle * 0.5;
                float2 sc = float2(sin(ha), cos(ha));
                float2 q = float2(abs(p.x), p.y);
                float rd = abs(length(q) - r) - w * 0.5;
                return max(rd, sc.y * q.x - sc.x * q.y);
            }

            float sdHeart_f(float2 p, float r) {
                // IQ's heart SDF, scaled by r
                float2 q = float2(abs(p.x / r), -p.y / r + 0.5);

                if (q.y + q.x > 1.0) {
                    float2 d = q - float2(0.25, 0.75);
                    return (length(d) - M_SQRT2_F / 4.0) * r;
                }
                float dot1 = q.x * q.x + (q.y - 1.0) * (q.y - 1.0);
                float m = max(q.x + q.y, 0.0) * 0.5;
                float2 d2 = q - float2(m, m);
                float dot2 = d2.x * d2.x + d2.y * d2.y;
                return sqrt(min(dot1, dot2)) * sign(q.x - q.y) * r;
            }

            float sdCross_f(float2 p, float b, float h, float r) {
                // IQ's cross SDF - b is arm width, h is arm length, r is corner radius
                float2 q = abs(p);
                // Swap so q.x >= q.y
                if (q.y > q.x) q = q.yx;
                // Distance to cross shape
                float dx = q.x - h;
                float dy = q.y - b;
                float k = max(dy, dx);
                float2 w;
                if (k > 0.0) {
                    w = float2(max(dx, 0.0), max(dy, 0.0));
                } else {
                    w = float2(b - q.x, -k);
                }
                return sign(k) * length(max(w, 0.0)) - r;
            }

            float sdMoon_f(float2 p, float d, float ra, float rb) {
                // IQ's moon SDF: d=distance, ra=outer radius, rb=inner radius
                float qx = p.x;
                float qy = abs(p.y);
                float a = (ra * ra - rb * rb + d * d) / (2.0 * d);
                float b = sqrt(max(ra * ra - a * a, 0.0));
                if (d * (qx * b - qy * a) > d * d * max(b - qy, 0.0)) {
                    return length(float2(qx - a, qy - b));
                }
                return max(length(float2(qx, qy)) - ra,
                          -(length(float2(qx - d, qy)) - rb));
            }

            float sdEgg_f(float2 p, float he, float ra, float rb, float bu) {
                // IQ's egg SDF: he=height, ra=bottom radius, rb=top radius, bu=bulge
                // Precompute shape parameters
                float r = 0.5 * (he + ra + rb) / bu;
                float da = r - ra;
                float db = r - rb;
                float y = (db * db - da * da - he * he) / (2.0 * he);
                float x = sqrt(max(0.0, da * da - y * y));

                // Per-pixel evaluation (negate p.y so pointy end is at top)
                float qx = abs(p.x);
                float qy = -p.y;
                float k = qy * x - qx * y;
                if (k > 0.0 && k < he * (qx + x)) {
                    return length(float2(qx + x, qy + y)) - r;
                }
                return min(length(float2(qx, qy)) - ra,
                           length(float2(qx, qy - he)) - rb);
            }

            float sdVesica_f(float2 p, float w, float h) {
                // IQ's vesica: tips on x at w, h the half-thickness. A taller
                // one is the lens stood on end (its arcs pass a half-circle
                // when h > w, two round lobes). Twin of sdf.ts sdVesica.
                if (h > w) { p = p.yx; float t = w; w = h; h = t; }
                float d = 0.5 * (w * w - h * h) / h;
                float2 q = abs(p);
                if (w * q.y < d * (q.x - w)) {
                    // c.yx = (w, 0), c.z = 0
                    return length(float2(q.x - w, q.y));
                }
                // c.yx = (0, -d), c.z = d+h
                return length(float2(q.x, q.y + d)) - (d + h);
            }

            float evaluateSDFShape(float2 p, int shapeType,
                                   float A, float B, float C, float D) {
                switch (shapeType) {
                    case 0:  return sdCircle_f(p, A);
                    case 1:  return sdBox_f(p, float2(A, B));
                    case 2:  return sdRoundedBox_f(p, float2(A, B), C);
                    case 3:  return sdEllipse_f(p, float2(A, B));
                    case 4:  return sdCapsule_f(p, A, B);
                    case 5: {
                        // Trapezoid: A=r1 (half-width bottom), B=r2 (half-width top), C=he (half-height)
                        float r1 = A, r2 = B, he = C;
                        float2 k1 = float2(r2, he);
                        float2 k2 = float2(r2 - r1, 2.0 * he);
                        float qx = abs(p.x);
                        float qy = p.y;
                        float cax = qx - min(qx, qy < 0.0 ? r1 : r2);
                        float cay = abs(qy) - he;
                        float k2Dot = dot(k2, k2);
                        float sbx = qx - r1, sby = qy + he;
                        float t = clamp((sbx * k2.x + sby * k2.y) / k2Dot, 0.0, 1.0);
                        float cbx = sbx - k2.x * t, cby = sby - k2.y * t;
                        float s = (cbx < 0.0 && cay < 0.0) ? -1.0 : 1.0;
                        return s * sqrt(min(cax * cax + cay * cay, cbx * cbx + cby * cby));
                    }
                    case 6:  return sdBox_f(float2(p.x - (p.y > 0.0 ? 1.0 : -1.0) * C * (abs(p.y) / B), abs(p.y)), float2(A, B));
                    case 7:  return sdEquilateralTriangle_f(p, A);
                    case 8:  return sdPentagon_f(p, A);
                    case 9:  return sdHexagon_f(p, A);
                    case 10: return sdOctagon_f(p, A);
                    case 11: return sdPie_f(p, A, B);
                    case 12: return sdArc_f(p, A, B, C);
                    case 13: return sdRing_f(p, A, B, C);
                    case 14: return sdHeart_f(p, A);
                    case 15: return sdCross_f(p, A, B, C);
                    case 16: return sdMoon_f(p, A, B, C);
                    case 17: return sdEgg_f(p, A, B, C, D);
                    case 18: return sdVesica_f(p, A, B);
                    default: return sdCircle_f(p, A);
                }
            }

            kernel void generateSDFShape(
                texture2d<float, access::write> sdfOut [[texture(0)]],
                texture2d<float, access::write> imageOut [[texture(1)]],
                constant SDFShapeParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (int(gid.x) >= params.width || int(gid.y) >= params.height) return;

                // [-1, 1] per side, offset; then #1213's isotropic space (the long side -1..1) unless an old board stretches
                float2 dims = float2(float(params.width), float(params.height));
                float2 uv = (float2(gid) / dims - 0.5) * 2.0;
                uv.x -= params.offsetX * 2.0;
                uv.y -= params.offsetY * 2.0;
                if (params.stretch < 0.5) uv *= dims / max(dims.x, dims.y);
                float unitPx = (params.stretch > 0.5 ? min(dims.x, dims.y) : max(dims.x, dims.y)) * 0.5;   // px per unit

                // Apply rotation
                float cosR = cos(params.rotation);
                float sinR = sin(params.rotation);
                float2 ruv = float2(uv.x * cosR + uv.y * sinR,
                                   -uv.x * sinR + uv.y * cosR);

                float d = evaluateSDFShape(ruv, params.shapeType,
                                           params.paramA, params.paramB,
                                           params.paramC, params.paramD);

                float aa = 1.5 / unitPx;   // automatic AA: ~1.5px, crisp at any size
                float eb = params.edgeBand;

                // #430 Part 3: write the ANALYTIC signed distance so a bevel can skip
                // the raster JFA/AEDT entirely. Contract: pixels, POSITIVE INSIDE, R.
                // d is shape-space and negative inside; 1 unit = unitPx px.
                float distPx = -d * unitPx;
                sdfOut.write(float4(distPx, distPx, distPx, 1.0), gid);

                // Image output: colored with automatic AA
                float inside = 1.0 - smoothstep(-aa, aa, d);
                // Edge band (colored edge) only if edgeBand > 0
                float edge = 0.0;
                if (eb > 0.0) {
                    edge = smoothstep(-eb - aa, -eb, d) * (1.0 - smoothstep(eb, eb + aa, d));
                }
                float4 color = mix(params.bgColor, params.fillColor, inside);
                color = mix(color, params.edgeColor, edge);
                // Premultiply alpha for correct blending
                color = float4(color.rgb * color.a, color.a);
                imageOut.write(color, gid);
            }

            // =================================================================
            // Brush Painting Kernels
            // =================================================================

            struct BlankParams {
                float r, g, b, a;
                int width, height;
            };

            kernel void createBlank(
                texture2d<float, access::write> output [[texture(0)]],
                constant BlankParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;
                // Premultiply alpha
                output.write(float4(params.r * params.a, params.g * params.a, params.b * params.a, params.a), gid);
            }

            struct BrushStampParams {
                float x, y;           // center position in pixels
                float radius;         // brush radius in pixels
                float hardness;       // 0.0 = soft, 1.0 = hard edge
                float r, g, b, a;     // brush color
                float opacity;        // stamp opacity
                int blendMode;        // 0=normal, 1=erase, 2=stroke layer
                int width, height;    // texture dimensions
                int originX, originY; // dispatch region origin offset
                int renderingMode;    // 0..3 = Glaze family, 4..5 = Blending family (used when blendMode=2)
                // Grain (paper texture). hasGrain=0 means no grain texture is
                // bound and all grain fields are ignored.
                int hasGrain;
                float grainDepth;     // modulation depth (0-1)
                float grainScale;     // UV scale
                int grainMode;        // 0 = moving, 1 = texturized (per CanvasBindings)
                float grade;          // contrast curve on grain value
                int grainW, grainH;   // grain texture dimensions
                // Per-stroke grain UV offset (pixels). Applied only when
                // grainMode == 0 (Moving), so overlapping strokes sample
                // different grain regions and fill each other's holes.
                float grainOffsetX, grainOffsetY;
                float grainMovement;
                // Selection mask (R8 alpha, sized to canvas). hasMask=0 means
                // no mask is bound and the per-fragment alpha multiplier is 1.
                int hasMask;
                // Intra-stroke buildup rate (#552). 0 = classic flat Glaze.
                // See compositeStrokeLayer.
                float buildup;
                // 0 = multiply (soft alpha modulation), 1 = height/stencil
                // (dry media: opaque paint through a pressure-cut grain
                // height field). See the grain branch in the kernel.
                int grainApply;
                // Grain mip bias: 0..1 -> 0..-2 mips (0.5 = tuned -1).
                float grainDetail;
                float grainDepthMin;
                // The Pixel brush (docs/brush-pixel.md): 0 = antialiased,
                // 1 = round, 2 = square. See stampRoundPixel.
                int aliasedShape;
            };

            // Deterministic per-(pixel, dab) hash in [0,1) for the
            // stochastically quantized wear deposits (#552 structured
            // fill) — see the D2DRenderer twin for the rationale.
            // Identical arithmetic on both platforms.
            static inline float hash01(uint2 pix, float cx, float cy) {
                uint h = pix.x * 374761393u + pix.y * 668265263u
                       + uint(abs(cx) * 128.0) * 2246822519u
                       + uint(abs(cy) * 128.0) * 3266489917u;
                h = (h ^ (h >> 13)) * 1274126177u;
                h = h ^ (h >> 16);
                return float(h & 0xFFFFu) / 65536.0;
            }

            // The grain under a pixel, graded, in [0,1] (0 recess, 1 peak).
            // Multiply mode applies mix(1, g, grainDepth); height mode cuts
            // it into a stencil. Canvas-anchored UV (Moving: grainMovement
            // drags it with the dab), band-limited, WRAP: see the D2D twin.
            static inline float sampleGrainLod(
                texture2d<float, access::sample> grainTex,
                float2 pos,
                int grainMode, float grainScale, float grade, float grainDetail,
                int grainW, int grainH,
                float grainOffsetX, float grainOffsetY,
                float2 center, float grainMovement
            ) {
                constexpr sampler grainSampler(coord::normalized,
                                               address::repeat,
                                               filter::linear,
                                               mip_filter::linear);
                float2 grainOff = (grainMode == 0) ? float2(grainOffsetX, grainOffsetY) - grainMovement * center : float2(0.0);
                float2 uv = (pos + grainOff) / (max(grainScale, 0.01) * float2(float(grainW), float(grainH)));
                // Grain Detail: mip bias below the Nyquist LOD, 0..1 ->
                // 0..-2 mips (0.5 = the tuned -1 default). Sharper-than-
                // Nyquist is safe under the subtract law. See the D2D twin.
                float lod = max(0.0, log2(1.0 / max(grainScale, 0.01)) - grainDetail * 2.0);
                float grainVal = grainTex.sample(grainSampler, uv, level(lod)).r;
                if (grade > 0.0) {
                    grainVal = pow(grainVal, 1.0 / (1.0 + grade * 4.0));
                }
                return grainVal;
            }

            // Compose a stroke-layer pixel for the six rendering modes.
            // Glaze (0..3): flat max-alpha (the envelope of overlapping dabs)
            // with a per-mode intensity boost. Blending (4..5): pressure-gated
            // mix of max-alpha and Porter-Duff "over" — flat at normal
            // pressure, builds up when the stroke crosses itself at HARD
            // pressure. Max-alpha is ripple-free; summing sub-saturating dabs
            // beads the soft fringe into visible "corduroy" stripes, so full
            // accumulation lives at the stroke->layer composite, not here.
            // See WATERCOLOR.md.
            static inline float4 compositeStrokeLayer(
                float4 existing,
                float stampAlpha,
                float ceilAlpha,
                float depositAlpha,
                float3 color,
                int renderingMode,
                float pressure
            ) {
                // renderingMode: 0..3 = Glaze (flat envelope + optional capped
                // buildup), 4..5 = Blending.
                if (renderingMode < 4) {
                    // Glaze: max-alpha with a per-mode intensity boost. Flat — a
                    // stroke does not build up within itself.
                    // boost: 1.0, 1.15, 1.30, 1.45.
                    float boost = 1.0 + float(renderingMode) * 0.15;
                    float newAlpha = max(existing.a, min(1.0, stampAlpha * boost));
                    // PRESERVE existing color when it has higher alpha (overlapping
                    // dabs maintain the first-down color instead of replacing it).
                    float3 outRGB = (stampAlpha * boost >= existing.a)
                        ? color * newAlpha
                        : existing.rgb;
                    // Buildup (#552 Procreate scrub-to-solid): each dab additionally
                    // deposits ONCE (final fires only — growth re-stamps pass
                    // deposit 0, keeping them idempotent) via Porter-Duff
                    // accumulation CAPPED at the dab's un-grained envelope
                    // (ceilAlpha). Pixels already at envelope no-op (no self-
                    // crossing deepening, no fringe striping); grain / tip-texture
                    // holes climb toward the envelope with repeated passes.
                    // depositAlpha == 0 leaves this bit-identical to the flat path.
                    if (depositAlpha > 0.0) {
                        float target = max(existing.a, min(1.0, ceilAlpha * boost));
                        float accum = min(existing.a + min(1.0, depositAlpha * boost) * (1.0 - existing.a), target);
                        if (accum > newAlpha) {
                            // Re-derive the pixel DIRECTLY from the brush
                            // colour at the new alpha — never incrementally
                            // from the stored bytes. The stroke layer is
                            // mono-colour per stroke (pull-tinted dabs aside),
                            // so this is exact. Both incremental forms fail in
                            // RGBA8: unpremultiplying the stored bytes
                            // amplifies the quantization error at small alpha
                            // (a purple scrub grew pink/blue patches — field
                            // report 2026-08-19), and blending a tiny deposit
                            // stalls low channels whose per-pass float
                            // increment rounds to zero forever.
                            outRGB = color * accum;
                            newAlpha = accum;
                        }
                    }
                    return float4(outRGB, newAlpha);
                }
                // Blending (4 = Uniform, 5 = Intense): pressure-gated blend of
                // max-alpha (flat, won't saturate at light/low-flow) and Porter-Duff
                // "over" (builds up as the stroke crosses itself). Build-up only
                // engages at HARD pressure; normal/medium pressure stays flat
                // (k~0, pure max-alpha). Hard pressure -> mostly over (a continuous
                // back-and-forth stroke builds toward solid). Intense engages a bit
                // earlier than Uniform.
                float a = clamp(stampAlpha, 0.0, 1.0);
                float maxA = max(existing.a, a);
                float overA = a + existing.a * (1.0 - a);
                // Uniform: ramp 0.40 -> 0.85 ; Intense: 0.30 -> 0.80 (engages a
                // bit earlier). Moderate-hard pressure (~0.6-0.7) already builds
                // up strongly; normal/light (<=0.4) stays flat (k~0).
                float k = (renderingMode == 5)
                    ? smoothstep(0.30, 0.80, pressure)
                    : smoothstep(0.40, 0.85, pressure);
                float outA = mix(maxA, overA, k);
                float3 outRGB = color * outA;
                return float4(outRGB, outA);
            }

            // One round dab's effect on one pixel: the whole per-pixel math of
            // a stamp, shared by the single-dab kernel and the fused batch
            // kernel so the two cannot drift (#767, docs/brush-stamp-batch.md).
            // `px` is the pixel as the target holds it; returns false where the
            // dab does not touch the pixel, else updates `px` to the result.
            static inline bool stampRoundPixel(
                uint2 texCoord,
                thread float4& px,
                thread const BrushStampParams& params,
                texture2d<float, access::sample> grainTex,
                texture2d<float, access::read> maskTex
            ) {
                float2 pos = float2(texCoord) + 0.5;
                float2 center = float2(params.x, params.y);
                float dist = length(pos - center);
                float falloff = 1.0;
                if (params.aliasedShape != 0) {
                    // The Pixel brush (docs/brush-pixel.md): the pixel is in
                    // or out, by its centre. Whole-pixel centres and radii
                    // never tie on the edge. See the D2D twin.
                    float2 off = abs(pos - center);
                    bool inside = (params.aliasedShape == 2) ? max(off.x, off.y) < params.radius
                                                             : dot(off, off) < params.radius * params.radius;
                    if (!inside) return false;
                } else {
                    if (dist > params.radius) return false;

                    float t = dist / params.radius;
                    float falloffWidth = max(1.0 - params.hardness, 0.001);
                    float falloffT = clamp((t - params.hardness) / falloffWidth, 0.0, 1.0);
                    float shape = 1.0 - smoothstep(0.0, 1.0, falloffT);

                    float pixelWidth = 1.0 / max(params.radius, 1.0);
                    float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
                    falloff = shape * aa;
                }

                // Canvas is premultiplied — read EARLY: height-mode grain
                // reads the stroke's own accumulated alpha as WEAR.
                float4 existing = px;

                // preGrain = the dab's UN-GRAINED envelope (shape falloff
                // included, so soft edges stay soft under buildup). Grain /
                // mask modulate on top.
                float preGrain = params.a * params.opacity * falloff;
                float grainMul = 1.0;
                bool heightGrain = false;
                float pen = saturate(params.opacity);

                // Grain modulation — paper texture breaks up the stamp.
                if (params.hasGrain) {
                    if (params.grainApply == 1) {
                        // AMPLIFIED SUBTRACT height model (#552 v2, after
                        // the Krita/Photoshop reference formulas: Height =
                        // clamp(w*dab - tex)). Graded ink everywhere the lead
                        // clears the tooth: light touch = sparse LIGHT marks
                        // on the peaks, full pressure saturates to solid.
                        // See the D2D twin.
                        float g = sampleGrainLod(
                            grainTex, pos,
                            params.grainMode, params.grainScale, params.grade,
                            params.grainDetail,
                            params.grainW, params.grainH,
                            params.grainOffsetX, params.grainOffsetY,
                            float2(params.x, params.y), params.grainMovement
                        );
                        float lift = 1.8 * pen;
                        if (params.buildup > 0.0) {
                            // Frequent-shallow retune (field 2026-08-19:
                            // rare-deep bites read as scattered dark dots).
                            // See the D2D twin.
                            float bite = pow(hash01(uint2(0u, 0u), params.x, params.y),
                                             3.0 / max(params.buildup * (0.5 + pen), 0.05));
                            float gate = 0.15 + 0.85 * smoothstep(0.0, 0.25, existing.a);
                            // Capped, texture-modulated, radially faded — a
                            // soft pressure dwell, never a hard-edged stamp.
                            // See the D2D twin.
                            float biteRadial = 1.0 - saturate(dist / params.radius);
                            lift += 0.15 * bite * gate * (0.4 + 0.6 * g) * biteRadial * biteRadial;
                        }
                        // Pressure crush (Depth Min, #552) - see D2D twin.
                        // Gate at 0.7: only the top ~30% of pressure crushes.
                        float dmin = (params.grainDepthMin < 0.0) ? params.grainDepth : params.grainDepthMin;
                        float depth = mix(params.grainDepth, dmin, smoothstep(0.7, 1.0, pen));
                        grainMul = saturate(lift - (1.0 - g) * depth);
                        preGrain = params.a * falloff;
                        heightGrain = true;
                    } else {
                        float g = sampleGrainLod(
                            grainTex, pos,
                            params.grainMode, params.grainScale, params.grade,
                            params.grainDetail,
                            params.grainW, params.grainH,
                            params.grainOffsetX, params.grainOffsetY,
                            float2(params.x, params.y), params.grainMovement
                        );
                        grainMul = mix(1.0, g, params.grainDepth);
                    }
                }

                // Selection mask — clip the dab to the active selection at sub-
                // pixel fidelity. Mask is sized 1:1 with the canvas, so sample
                // at texCoord. mask=0 outside selection → stamp contributes 0.
                float maskMul = 1.0;
                if (params.hasMask) {
                    maskMul = maskTex.read(texCoord).r;
                }
                float stampAlpha = preGrain * grainMul * maskMul;
                // Multiply-mode buildup (#552): grain floored at 0.05 so a
                // pure-black grain valley still fills under scrubbing;
                // ceiling = the un-grained envelope, mask-clamped. Height
                // mode needs no deposit — the flip lottery does all the
                // accumulating.
                float depositA = 0.0;
                if (params.buildup > 0.0 && !heightGrain) {
                    depositA = preGrain * max(grainMul, 0.05) * maskMul * params.buildup;
                }

                float4 result;

                if (params.blendMode == 1) {
                    // Erase: scale all premultiplied channels by (1 - stampAlpha)
                    result = existing * (1.0 - stampAlpha);
                } else if (params.blendMode == 2) {
                    // Stroke layer path — branch on renderingMode for watercolor
                    // Glaze vs Blending behavior. At stamp opacity 1.0 all six
                    // modes collapse to near-identical output.
                    result = compositeStrokeLayer(
                        existing, stampAlpha, preGrain * maskMul, depositA,
                        float3(params.r, params.g, params.b),
                        params.renderingMode, params.opacity
                    );
                } else {
                    // Normal: premultiplied Porter-Duff over
                    float3 brushColor = float3(params.r, params.g, params.b);
                    float outA = stampAlpha + existing.a * (1.0 - stampAlpha);
                    float3 outRGB = brushColor * stampAlpha + existing.rgb * (1.0 - stampAlpha);
                    result = float4(outRGB, outA);
                }

                px = result;
                return true;
            }

            kernel void brushStamp(
                texture2d<float, access::read_write> canvas [[texture(0)]],
                texture2d<float, access::sample> grainTex [[texture(1)]],
                texture2d<float, access::read> maskTex [[texture(2)]],
                constant BrushStampParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                uint2 texCoord = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                if (texCoord.x >= uint(params.width) || texCoord.y >= uint(params.height)) return;
                BrushStampParams p = params;
                float4 px = canvas.read(texCoord);
                if (!stampRoundPixel(texCoord, px, p, grainTex, maskTex)) return;
                canvas.write(px, texCoord);
            }

            // Fused round-dab batch (#767 finding 11, docs/brush-stamp-batch.md):
            // ONE dispatch over the batch's union rect instead of one per dab.
            // Each thread owns one pixel, reads it once, applies its tile's
            // dabs in batch order with the single-dab math, and rounds between
            // dabs THROUGH the target (write, fence, read back), so each dab
            // reads exactly what the per-dab path's store left: byte-identical.
            // A register round (half4) is not: it disagreed with the 16F
            // store by one 8-bit step after commit.
            struct FusedDab {
                float x, y;
                float radius;
                float opacity;
                float buildup;
            };
            struct BrushStampFusedParams {
                BrushStampParams shared;   // batch-wide fields; per-dab ones overwritten
                int regionW, regionH;      // dispatch region (origin = shared.originX/Y)
                int tilesX;                // bins across
                int binTile;               // bin edge in pixels (DabTileBins.h FusedBinTile)
            };
            // The fused stamp's rounding between dabs (FusedRoundMode): each
            // pipeline is built for one mode, so a register-rounding kernel
            // carries no texture round trip at all (#767).
            constant int kFusedRoundMode [[function_constant(0)]];

            // Float -> half -> float rounded toward zero, exactly (#767). Bit
            // tests, not isnan/isinf: the library builds with fast math.
            static inline float magerieHalfTowardZero(float x) {
                const uint u = as_type<uint>(x);
                if ((u & 0x7F800000u) == 0x7F800000u) return x;            // inf, NaN pass through
                const uint sign = u & 0x80000000u;
                const float ax = as_type<float>(u & 0x7FFFFFFFu);
                if (ax >= 65536.0f) return as_type<float>(sign | as_type<uint>(65504.0f));
                if (ax < 6.103515625e-05f) {                                 // half subnormals: 2^-24 steps
                    return as_type<float>(sign | as_type<uint>(floor(ax * 16777216.0f) / 16777216.0f));
                }
                return as_type<float>(u & 0xFFFFE000u);
            }
            // Round a pixel exactly as the target's store would between two
            // dabs (FusedRoundMode): 1 = toward zero, 2 = nearest even, 3 = none.
            static inline float4 magerieRoundAsStore(float4 v, int mode) {
                if (mode == 1) {
                    // Zero and the normal half range (all paint values but the
                    // faintest): dropping the 13 low mantissa bits IS toward
                    // zero, one AND per channel. One unsigned compare tests the
                    // range: below 2^-14 wraps above it. Subnormals, overflow,
                    // inf and NaN take the exact scalar path.
                    const uint4 u = as_type<uint4>(v);
                    const uint4 mag = u & 0x7FFFFFFFu;
                    if (all(select(mag - 0x38800000u, uint4(0u), mag == 0u) <= 0x0EFFE000u)) {
                        return as_type<float4>(u & 0xFFFFE000u);
                    }
                    return float4(magerieHalfTowardZero(v.x), magerieHalfTowardZero(v.y),
                                  magerieHalfTowardZero(v.z), magerieHalfTowardZero(v.w));
                }
                if (mode == 2) return float4(half4(v));
                return v;
            }

            // The float-store rounding probe (#767): stores each value into an
            // RGBA16F and an RGBA32F texture and writes the shader's emulations
            // beside it, so the host compares the store with exactly what the
            // fused kernel would compute. count == 0 (the warm-up) exits first.
            struct StoreProbeParams { uint pixels; };
            kernel void storeRoundingProbe(
                texture2d<float, access::write> out16 [[texture(0)]],
                texture2d<float, access::write> out32 [[texture(1)]],
                constant StoreProbeParams& sp [[buffer(0)]],
                device const float* inputs [[buffer(1)]],
                device float* towardZero [[buffer(2)]],
                device float* nearestEven [[buffer(3)]],
                uint gid [[thread_position_in_grid]]
            ) {
                if (gid >= sp.pixels) return;
                const float4 v = float4(inputs[gid * 4], inputs[gid * 4 + 1], inputs[gid * 4 + 2], inputs[gid * 4 + 3]);
                out16.write(v, uint2(gid, 0));
                out32.write(v, uint2(gid, 0));
                const float4 tz = magerieRoundAsStore(v, 1);
                const float4 ne = magerieRoundAsStore(v, 2);
                for (uint c = 0; c < 4; ++c) {
                    towardZero[gid * 4 + c] = tz[c];
                    nearestEven[gid * 4 + c] = ne[c];
                }
            }

            kernel void brushStampBatchFused(
                texture2d<float, access::read_write> canvas [[texture(0)]],
                texture2d<float, access::sample> grainTex [[texture(1)]],
                texture2d<float, access::read> maskTex [[texture(2)]],
                constant BrushStampFusedParams& fp [[buffer(0)]],
                device const FusedDab* dabs [[buffer(1)]],
                device const uint2* tileRanges [[buffer(2)]],
                device const uint* tileDabs [[buffer(3)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(fp.regionW) || gid.y >= uint(fp.regionH)) return;
                uint2 texCoord = uint2(gid.x + uint(fp.shared.originX), gid.y + uint(fp.shared.originY));
                if (texCoord.x >= uint(fp.shared.width) || texCoord.y >= uint(fp.shared.height)) return;
                uint2 range = tileRanges[(gid.y / uint(fp.binTile)) * uint(fp.tilesX) + gid.x / uint(fp.binTile)];
                if (range.y == 0) return;
                float4 px = canvas.read(texCoord);
                bool touched = false;
                BrushStampParams p = fp.shared;
                for (uint k = 0; k < range.y; ++k) {
                    FusedDab d = dabs[tileDabs[range.x + k]];
                    p.x = d.x;
                    p.y = d.y;
                    p.radius = d.radius;
                    p.opacity = d.opacity;
                    p.buildup = d.buildup;
                    if (stampRoundPixel(texCoord, px, p, grainTex, maskTex)) {
                        // Round exactly as the per-dab store does: in registers
                        // where the probe matched the device's store, else
                        // through the texture.
                        if (kFusedRoundMode == 0) {
                            canvas.write(px, texCoord);
                            canvas.fence();
                            px = canvas.read(texCoord);
                        } else {
                            px = magerieRoundAsStore(px, kFusedRoundMode);
                            touched = true;
                        }
                    }
                }
                if (touched) canvas.write(px, texCoord);
            }

            kernel void clearTexture(
                texture2d<float, access::read_write> canvas [[texture(0)]],
                constant BlankParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;
                // Premultiply alpha
                canvas.write(float4(params.r * params.a, params.g * params.a, params.b * params.a, params.a), gid);
            }

            struct BrushStampTexturedParams {
                float x, y;           // center position in pixels
                float radius;         // brush radius in pixels
                float hardness;       // contrast curve on shape alpha
                float r, g, b, a;     // brush color
                float opacity;        // stamp opacity
                int blendMode;        // 0=normal, 1=erase, 2=stroke-layer
                int width, height;    // canvas dimensions
                int originX, originY; // dispatch region origin
                float rotation;       // dab rotation in radians
                int shapeW, shapeH;   // shape texture dimensions
                int renderingMode;    // 0..5 — see compositeStrokeLayer()
                int hasGrain;
                float grainDepth;
                float grainScale;
                int grainMode;
                float grade;
                int grainW, grainH;
                float grainOffsetX, grainOffsetY;  // per-stroke grain offset (Moving)
                float grainMovement;
                int hasMask;          // see BrushStampParams::hasMask
                float roundness;      // 0..1, 1 = circle; squashes minor axis
                int flipX, flipY;     // mirror shape on local axis (0/1)
                float buildup;        // intra-stroke buildup rate (#552)
                int grainApply;       // 0 = multiply, 1 = height/stencil
                float grainDetail;    // grain mip bias: 0..1 -> 0..-2 mips
                float grainDepthMin;  // pressure-crush floor; < 0 = follow depth
            };

            // One textured dab's effect on one pixel, shared by the single-dab
            // kernel and the fused batch kernel (#767, docs/brush-stamp-batch.md).
            // Returns false where the dab does not touch the pixel.
            // Per-dab constants of the textured stamp (#767): everything
            // stampTexturedPixel derives from the dab alone, not the pixel. The
            // fused kernel computes them once per dab per threadgroup instead of
            // once per pixel x dab; the single-dab kernel computes them per pixel
            // through the same function, so the two cannot drift.
            struct TexDabK {
                float cosR, sinR;      // rotation into shape space
                float shapeLod;        // shape mip level for the minification
                float duv;             // 0.25 canvas px in shape UV
                float pixelWidth;      // 1 canvas px of the AA ramp, in radii
            };
            // Threads in a fused-stamp group: kFusedDabTile^2 (DabTileBins.h),
            // asserted where the textured fused batch is dispatched.
            constant uint kFusedGroupThreads = 256;
            static inline TexDabK texDabK(thread const BrushStampTexturedParams& params) {
                TexDabK k;
                k.cosR = cos(-params.rotation);
                k.sinR = sin(-params.rotation);
                float texelsPerPixel = float(max(params.shapeW, params.shapeH))
                                     / max(params.radius * 2.0, 1.0);
                // Height mode samples the tip FULL-band (+0.25): see stampTexturedPixelK.
                bool heightField = (params.hasGrain && params.grainApply == 1);
                k.shapeLod = heightField
                    ? max(0.0, log2(texelsPerPixel) + 0.25)
                    : max(0.0, log2(texelsPerPixel) - 1.0);
                k.duv = 0.25 / max(params.radius * 2.0, 1.0);
                k.pixelWidth = 1.0 / max(params.radius, 1.0);
                return k;
            }

            static inline bool stampTexturedPixelK(
                thread const TexDabK& kc,
                uint2 texCoord,
                thread float4& px,
                thread const BrushStampTexturedParams& params,
                texture2d<float, access::sample> shapeTex,
                texture2d<float, access::sample> grainTex,
                texture2d<float, access::read> maskTex
            ) {

                float2 pos = float2(texCoord) + 0.5;
                float2 center = float2(params.x, params.y);
                float2 delta = pos - center;

                // Early radius check (square bounds)
                if (abs(delta.x) > params.radius || abs(delta.y) > params.radius) return false;

                // Rotate UV into shape texture space
                float cosR = kc.cosR;
                float sinR = kc.sinR;
                float2 rotated = float2(
                    delta.x * cosR - delta.y * sinR,
                    delta.x * sinR + delta.y * cosR
                );

                // Roundness: squash the dab's minor (local Y) axis. Dividing the
                // local Y by roundness stretches the sampling so a canvas point at
                // |y| = radius*roundness maps to the shape edge — an ellipse with
                // minor axis radius*roundness. roundness 1 == circle (shaped ==
                // rotated, length unchanged). Flip mirrors the shape on its local
                // axis (footprint is sign-invariant, only the UV/texture mirrors).
                float2 shaped = float2(rotated.x, rotated.y / max(params.roundness, 0.001));
                if (params.flipX != 0) shaped.x = -shaped.x;
                if (params.flipY != 0) shaped.y = -shaped.y;

                // Map to 0-1 UV (shaped coords are in [-radius, radius])
                float2 uv = shaped / (params.radius * 2.0) + 0.5;
                if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return false;

                // Sample shape texture (red channel as alpha mask).
                // Filtered, not read(): a 1024px shape stamped at a 20-40px dab
                // is 25-50x minification, and point sampling stair-steps any
                // clean shape edge (#309). Shape textures from LoadImageFromFile
                // carry mips; compute kernels have no implicit derivatives, so
                // derive the LOD from the minification ratio. A single trilinear
                // tap at that LOD still quantizes the edge to the mip-texel grid
                // (~1 canvas px), so take a 2x2 stratified average one level
                // sharper — sub-texel edge positions resolve to a smooth ramp
                // and the shape interior stays as sharp as the footprint allows.
                // Non-mipmapped shapes (pipeline outputs via in-shape) clamp to
                // level 0 = bilinear, still better than truncation.
                constexpr sampler shapeSampler(coord::normalized,
                                               address::clamp_to_edge,
                                               filter::linear,
                                               mip_filter::linear);
                // Height mode samples the tip FULL-band (+0.25): its interior
                // speckle joins a thresholded field, and the #309 sharp bias
                // re-rolls aliased noise per dab. See the D2D twin.
                bool heightField = (params.hasGrain && params.grainApply == 1);
                float shapeLod = kc.shapeLod;
                // 0.25 canvas px expressed in UV units; uv axes are a rotation
                // of canvas axes, which a box average doesn't care about.
                float duv = kc.duv;
                float shapeAlpha = 0.25 * (
                    shapeTex.sample(shapeSampler, uv + float2(-duv, -duv), level(shapeLod)).r +
                    shapeTex.sample(shapeSampler, uv + float2( duv, -duv), level(shapeLod)).r +
                    shapeTex.sample(shapeSampler, uv + float2(-duv,  duv), level(shapeLod)).r +
                    shapeTex.sample(shapeSampler, uv + float2( duv,  duv), level(shapeLod)).r);

                // Apply hardness as contrast curve on shape alpha
                // hardness 0 = raw shape, hardness 1 = thresholded to crisp edge
                float contrast = 1.0 + params.hardness * 9.0; // 1x to 10x contrast
                shapeAlpha = clamp(pow(shapeAlpha, 1.0 / contrast), 0.0, 1.0);

                // Anti-alias at the (possibly elliptical) boundary. `shaped`
                // carries the roundness squash, so its length traces the ellipse;
                // roundness 1 collapses to the original circular footprint.
                float dist = length(shaped);
                float pixelWidth = kc.pixelWidth;
                float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, dist / params.radius);
                float falloff = shapeAlpha * aa;

                // Read EARLY: height-mode grain reads the stroke's own
                // accumulated alpha as WEAR (see brushStamp).
                float4 existing = px;

                float stampAlpha = params.a * params.opacity * falloff;
                float grainMul = 1.0;
                float envOpacity = params.opacity;
                bool heightGrain = false;
                float pen = saturate(params.opacity);
                float depositTex = shapeAlpha;
                if (params.hasGrain) {
                    if (params.grainApply == 1) {
                        // AMPLIFIED SUBTRACT height model — see brushStamp.
                        // Tip gates coverage as a normalized silhouette mask.
                        float g = sampleGrainLod(
                            grainTex, pos,
                            params.grainMode, params.grainScale, params.grade,
                            params.grainDetail,
                            params.grainW, params.grainH,
                            params.grainOffsetX, params.grainOffsetY,
                            float2(params.x, params.y), params.grainMovement
                        );
                        float lift = 1.8 * pen;
                        if (params.buildup > 0.0) {
                            // Frequent-shallow retune (field 2026-08-19:
                            // rare-deep bites read as scattered dark dots).
                            // See the D2D twin.
                            float bite = pow(hash01(uint2(0u, 0u), params.x, params.y),
                                             3.0 / max(params.buildup * (0.5 + pen), 0.05));
                            float gate = 0.15 + 0.85 * smoothstep(0.0, 0.25, existing.a);
                            // Capped, texture-modulated, radially faded — a
                            // soft pressure dwell, never a hard-edged stamp.
                            // See the D2D twin.
                            float biteRadial = 1.0 - saturate(dist / params.radius);
                            lift += 0.15 * bite * gate * (0.4 + 0.6 * g) * biteRadial * biteRadial;
                        }
                        // Pressure crush (Depth Min, #552) - see D2D twin.
                        // Gate at 0.7: only the top ~30% of pressure crushes.
                        float dmin = (params.grainDepthMin < 0.0) ? params.grainDepth : params.grainDepthMin;
                        float depth = mix(params.grainDepth, dmin, smoothstep(0.7, 1.0, pen));
                        float shapeMask = smoothstep(0.15, 0.45, shapeAlpha);
                        grainMul = saturate(lift - (1.0 - g) * depth) * shapeMask;
                        stampAlpha = params.a * aa * grainMul;
                        envOpacity = 1.0;
                        heightGrain = true;
                    } else {
                        float g = sampleGrainLod(
                            grainTex, pos,
                            params.grainMode, params.grainScale, params.grade,
                            params.grainDetail,
                            params.grainW, params.grainH,
                            params.grainOffsetX, params.grainOffsetY,
                            float2(params.x, params.y), params.grainMovement
                        );
                        grainMul = mix(1.0, g, params.grainDepth);
                        stampAlpha *= grainMul;
                        depositTex = shapeAlpha * grainMul;
                    }
                }

                // Selection mask — see brushStamp.
                float maskMul = 1.0;
                if (params.hasMask) {
                    maskMul = maskTex.read(texCoord).r;
                    stampAlpha *= maskMul;
                }
                float quadEnv = params.a * envOpacity * aa * maskMul;
                // Multiply-mode buildup (#552): ceiling is the QUAD envelope
                // (tip texture excluded — scrubbing fills the tip's own
                // speckle holes toward a solid footprint); the deposit
                // carries texture x grain, floored so near-black texels
                // still fill gradually. Height mode needs no deposit — the
                // flip lottery does all the accumulating.
                float depositA = 0.0;
                if (params.buildup > 0.0 && !heightGrain) {
                    depositA = quadEnv * max(depositTex, 0.05) * params.buildup;
                }

                // Same blending logic as brushStamp (normal/erase/stroke-layer)
                float4 result;
                if (params.blendMode == 1) {
                    result = existing * (1.0 - stampAlpha);
                } else if (params.blendMode == 2) {
                    result = compositeStrokeLayer(
                        existing, stampAlpha, quadEnv, depositA,
                        float3(params.r, params.g, params.b),
                        params.renderingMode, params.opacity
                    );
                } else {
                    float3 brushColor = float3(params.r, params.g, params.b);
                    float outA = stampAlpha + existing.a * (1.0 - stampAlpha);
                    float3 outRGB = brushColor * stampAlpha + existing.rgb * (1.0 - stampAlpha);
                    result = float4(outRGB, outA);
                }
                px = result;
                return true;
            }

            static inline bool stampTexturedPixel(
                uint2 texCoord,
                thread float4& px,
                thread const BrushStampTexturedParams& params,
                texture2d<float, access::sample> shapeTex,
                texture2d<float, access::sample> grainTex,
                texture2d<float, access::read> maskTex
            ) {
                TexDabK kc = texDabK(params);
                return stampTexturedPixelK(kc, texCoord, px, params, shapeTex, grainTex, maskTex);
            }

            kernel void brushStampTextured(
                texture2d<float, access::read_write> canvas [[texture(0)]],
                texture2d<float, access::sample> shapeTex [[texture(1)]],
                texture2d<float, access::sample> grainTex [[texture(2)]],
                texture2d<float, access::read> maskTex [[texture(3)]],
                constant BrushStampTexturedParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                uint2 texCoord = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                if (texCoord.x >= uint(params.width) || texCoord.y >= uint(params.height)) return;
                BrushStampTexturedParams p = params;
                float4 px = canvas.read(texCoord);
                if (!stampTexturedPixel(texCoord, px, p, shapeTex, grainTex, maskTex)) return;
                canvas.write(px, texCoord);
            }

            // Fused textured-dab batch: brushStampBatchFused's twin (same tile
            // binning, same between-dab round), with a per-dab rotation and
            // roundness (the stroke's, times the dab's tilt oval).
            struct FusedTexturedDab {
                float x, y;
                float radius;
                float opacity;
                float buildup;
                float rotation;
                float roundness;
            };
            struct BrushStampTexturedFusedParams {
                BrushStampTexturedParams shared;
                int regionW, regionH;
                int tilesX;                // bins across
                int binTile;               // bin edge in pixels
            };
            kernel void brushStampTexturedBatchFused(
                texture2d<float, access::read_write> canvas [[texture(0)]],
                texture2d<float, access::sample> shapeTex [[texture(1)]],
                texture2d<float, access::sample> grainTex [[texture(2)]],
                texture2d<float, access::read> maskTex [[texture(3)]],
                constant BrushStampTexturedFusedParams& fp [[buffer(0)]],
                device const FusedTexturedDab* dabs [[buffer(1)]],
                device const uint2* tileRanges [[buffer(2)]],
                device const uint* tileDabs [[buffer(3)]],
                uint2 gid [[thread_position_in_grid]],
                uint lid [[thread_index_in_threadgroup]]
            ) {
                // Each dab's constants (texDabK) are computed once per group,
                // not once per pixel: the group shares one bin, so one list.
                // Every thread stays to the end for the barriers; threads
                // outside the region or canvas just do not stamp.
                threadgroup FusedTexturedDab tgDabs[kFusedGroupThreads];
                threadgroup TexDabK tgK[kFusedGroupThreads];
                const uint chunk = kFusedGroupThreads;
                uint2 texCoord = uint2(gid.x + uint(fp.shared.originX), gid.y + uint(fp.shared.originY));
                uint2 range = tileRanges[(gid.y / uint(fp.binTile)) * uint(fp.tilesX) + gid.x / uint(fp.binTile)];
                const bool active = gid.x < uint(fp.regionW) && gid.y < uint(fp.regionH) &&
                                    texCoord.x < uint(fp.shared.width) && texCoord.y < uint(fp.shared.height);
                float4 px = (active && range.y > 0) ? canvas.read(texCoord) : float4(0.0);
                bool touched = false;
                BrushStampTexturedParams p = fp.shared;
                for (uint base = 0; base < range.y; base += chunk) {
                    const uint n = min(chunk, range.y - base);
                    threadgroup_barrier(mem_flags::mem_threadgroup);
                    if (lid < n) {
                        FusedTexturedDab d = dabs[tileDabs[range.x + base + lid]];
                        BrushStampTexturedParams q = fp.shared;
                        q.x = d.x;
                        q.y = d.y;
                        q.radius = d.radius;
                        q.opacity = d.opacity;
                        q.buildup = d.buildup;
                        q.rotation = d.rotation;
                        q.roundness = d.roundness;
                        tgDabs[lid] = d;
                        tgK[lid] = texDabK(q);
                    }
                    threadgroup_barrier(mem_flags::mem_threadgroup);
                    if (!active) continue;
                    for (uint k = 0; k < n; ++k) {
                        FusedTexturedDab d = tgDabs[k];
                        TexDabK kc = tgK[k];
                        p.x = d.x;
                        p.y = d.y;
                        p.radius = d.radius;
                        p.opacity = d.opacity;
                        p.buildup = d.buildup;
                        p.rotation = d.rotation;
                        p.roundness = d.roundness;
                        if (stampTexturedPixelK(kc, texCoord, px, p, shapeTex, grainTex, maskTex)) {
                            // Round exactly as the per-dab store does: in registers
                            // where the probe matched the device's store, else
                            // through the texture.
                            if (kFusedRoundMode == 0) {
                                canvas.write(px, texCoord);
                                canvas.fence();
                                px = canvas.read(texCoord);
                            } else {
                                px = magerieRoundAsStore(px, kFusedRoundMode);
                                touched = true;
                            }
                        }
                    }
                }
                if (active && touched) canvas.write(px, texCoord);
            }

            struct BrushSmudgeParams {
                float curX, curY;     // target dab center
                float prevX, prevY;   // source sample center
                float radius;         // dab radius
                float hardness;       // 0 = soft falloff, 1 = hard edge
                float strength;       // 0 = no effect, 1 = full pickup
                float opacity;        // per-dab moderator (pressure/flow)
                int width, height;    // texture dimensions
                int originX, originY; // dispatch region origin
                int hasMask;          // see BrushStampParams::hasMask
                int srcOriginX, srcOriginY; // canvas position of sourceTex's (0,0)
            };

            // Smudge: for each pixel within a circular dab at (curX, curY),
            // sample the canvas at the same offset from (prevX, prevY) and
            // lerp the existing pixel toward the sample. The sample comes from
            // `sourceTex`, the source rect copied before this dispatch (#780):
            // read from `canvas` itself, a thread could see a pixel another
            // thread of the same dispatch had or had not smudged yet, so the
            // result depended on GPU scheduling. `existing` is read only by the
            // thread that writes it. Dabs must still be serialized by the caller.
            kernel void brushSmudge(
                texture2d<float, access::read_write> canvas [[texture(0)]],
                texture2d<float, access::read> maskTex [[texture(1)]],
                texture2d<float, access::read> sourceTex [[texture(2)]],
                constant BrushSmudgeParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                uint2 texCoord = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                if (texCoord.x >= uint(params.width) || texCoord.y >= uint(params.height)) return;

                float2 pos = float2(texCoord) + 0.5;
                float2 cur = float2(params.curX, params.curY);
                float2 delta = pos - cur;
                float dist = length(delta);
                if (dist > params.radius) return;

                // Hardness falloff (matches brushStamp)
                float t = dist / params.radius;
                float falloffWidth = max(1.0 - params.hardness, 0.001);
                float falloffT = clamp((t - params.hardness) / falloffWidth, 0.0, 1.0);
                float shape = 1.0 - smoothstep(0.0, 1.0, falloffT);
                float pixelWidth = 1.0 / max(params.radius, 1.0);
                float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
                float falloff = shape * aa;

                // Source sample at the same offset from the previous dab center
                float2 srcPos = float2(params.prevX, params.prevY) + delta;
                int2 srcCoord = int2(floor(srcPos));
                srcCoord.x = clamp(srcCoord.x, 0, params.width - 1);
                srcCoord.y = clamp(srcCoord.y, 0, params.height - 1);
                float4 sampled = sourceTex.read(uint2(srcCoord - int2(params.srcOriginX, params.srcOriginY)));
                float4 existing = canvas.read(texCoord);

                // Lerp existing toward sampled. Strength is the per-stroke
                // feel; falloff + opacity give per-pixel and per-dab control.
                float blendAmount = clamp(params.strength * params.opacity * falloff, 0.0, 1.0);

                // Selection mask — clip both write and source side so smudge
                // inside a selection never pulls in pixels from outside.
                //   write side: blendAmount *= mask(texCoord) — pixels outside
                //               the selection aren't modified.
                //   source side: lerp `sampled` toward `existing` as the source
                //                mask falls off — sampled values from outside
                //                the selection are softly replaced by the
                //                destination's existing value, so they can't
                //                bleed into the inside-selection result.
                if (params.hasMask) {
                    float destMask = maskTex.read(texCoord).r;
                    float srcMask = maskTex.read(uint2(srcCoord)).r;
                    sampled = mix(existing, sampled, srcMask);
                    blendAmount *= destMask;
                }

                float4 result = existing * (1.0 - blendAmount) + sampled * blendAmount;
                canvas.write(result, texCoord);
            }

            // ── Wet-mix dab (Brush node Wet Mix: Pull / Dilution / Charge / Blur) ──
            //
            // One dispatch per dab into the WET buffer (a copy of the layer the
            // stroke paints in place, like brushSmudge) plus a COVERAGE buffer
            // (.a = the stroke's own coverage so far, the stroke-layer alpha the
            // transparent-buffer kernels keep in `existing.a`). Per pixel:
            //   1. soften: lerp toward a box-blurred read of the neighbourhood;
            //   2. pull:   lerp toward the pixel at the same offset from the
            //              PREVIOUS dab centre (the drag), premultiplied RGBA so
            //              a transparent canvas contributes nothing and dragging
            //              transparency erodes paint;
            //   3. deposit: brush colour by the stroke-layer coverage rules
            //              (wetCoverageStep = compositeStrokeLayer's alpha maths)
            //              scaled by `deposit` (dilution x charge, JS-side).
            // The footprint maths (shape LOD sampling, hardness, roundness, flip,
            // AA, grain multiply / height) is line-for-line the brushStamp /
            // brushStampTextured code with `existing.a` replaced by the
            // coverage channel wherever the stroke's own alpha is meant.
            // D2D twin: csBrushStampWet.
            struct BrushStampWetParams {
                float x, y;
                float prevX, prevY;
                float radius;
                float rotation;
                float hardness;
                float r, g, b, a;
                float opacity;
                float pull;
                float stampStrength;
                float pickup;
                float fresh;
                float deposit;
                float strokeOpacity;
                float blurRadius;
                int   bufSize;
                int   bufOriginX, bufOriginY;
                int   renderingMode;
                float buildup;
                float roundness;
                int   flipX, flipY;
                int   hasPrev;
                int   hasShape;
                int   shapeW, shapeH;
                int   hasGrain;
                int   grainW, grainH;
                float grainDepth;
                float grainScale;
                int   grainMode;
                float grade;
                int   grainApply;
                float grainDetail;
                float grainDepthMin;
                float grainOffsetX, grainOffsetY;
                float grainMovement;
                int   hasMask;
                int   width, height;
                int   originX, originY;
            };

            // The stroke-layer alpha rules of compositeStrokeLayer, applied to
            // the wet stroke's coverage channel. Returns the new coverage.
            static inline float wetCoverageStep(float cov, float stampAlpha, float ceilAlpha,
                                                float depositAlpha, int renderingMode,
                                                float pressure) {
                if (renderingMode < 4) {
                    float boost = 1.0 + float(renderingMode) * 0.15;
                    float newCov = max(cov, min(1.0, stampAlpha * boost));
                    if (depositAlpha > 0.0) {
                        float target = max(cov, min(1.0, ceilAlpha * boost));
                        float accum = min(cov + min(1.0, depositAlpha * boost) * (1.0 - cov), target);
                        newCov = max(newCov, accum);
                    }
                    return newCov;
                }
                float a = clamp(stampAlpha, 0.0, 1.0);
                float maxA = max(cov, a);
                float overA = a + cov * (1.0 - a);
                float k = (renderingMode == 5)
                    ? smoothstep(0.30, 0.80, pressure)
                    : smoothstep(0.40, 0.85, pressure);
                return mix(maxA, overA, k);
            }

            // The neighbourhood taps below read a read-only SNAPSHOT of the wet
            // / deposit buffer taken before this dab's dispatch, never the live
            // read_write target. Reading the live target would race the writes
            // of other threads in the same dispatch (a tap at texel T reads a
            // neighbour that another thread is writing), so the result would
            // depend on thread-group scheduling - stable on Apple's lockstep
            // grids, divergent on D3D11. The snapshot makes every tap see the
            // pre-dab state, which is also the correct semantics.
            static inline float4 wetReadClamped(texture2d<float, access::read> snap,
                                                int2 c, int w, int h) {
                c.x = clamp(c.x, 0, w - 1);
                c.y = clamp(c.y, 0, h - 1);
                return snap.read(uint2(c));
            }

            // Soft box average of radius `rad` px. 9x9 taps whose stride grows
            // with the radius, so the cost stays bounded and a big dab still
            // softens as far as the slider says.
            static inline float4 wetSampleBox(texture2d<float, access::read> snap,
                                              int2 c, float rad, int w, int h) {
                int k = min(4, int(ceil(rad)));
                int stride = max(1, int(ceil(rad / 4.0)));
                float4 sum = float4(0.0);
                float wsum = 0.0;
                for (int dy = -k; dy <= k; dy++) {
                    for (int dx = -k; dx <= k; dx++) {
                        float ring = float(max(abs(dx), abs(dy))) * float(stride);
                        float wgt = saturate((rad + 0.5 * float(stride) - ring) / float(stride));
                        sum += wetReadClamped(snap, c + int2(dx, dy) * stride, w, h) * wgt;
                        wsum += wgt;
                    }
                }
                return sum / max(wsum, 1e-5);
            }

            kernel void brushStampWet(
                texture2d<float, access::read_write> wet [[texture(0)]],
                texture2d<float, access::read_write> depositTex [[texture(1)]],
                texture2d<float, access::read_write> pickupBuf [[texture(2)]],
                // #682: the opaque-reference load of pickupBuf (.r): the same
                // decay and take with the sampled coverage fixed at 1. Read and
                // written only at this thread's own texel, so no snapshot.
                texture2d<float, access::read_write> pickupRef [[texture(9)]],
                texture2d<float, access::sample> shapeTex [[texture(3)]],
                texture2d<float, access::sample> grainTex [[texture(4)]],
                texture2d<float, access::read> maskTex [[texture(5)]],
                // Pre-dab read-only snapshots of wet / depositTex / pickupBuf
                // (see wetReadClamped). The neighbourhood taps read these; the
                // live read_write targets above are read only at this thread's
                // own texel (single-writer, race-free) and written.
                texture2d<float, access::read> wetSnap [[texture(6)]],
                texture2d<float, access::read> depSnap [[texture(7)]],
                texture2d<float, access::read> pickupSnap [[texture(8)]],
                constant BrushStampWetParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                uint2 texCoord = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                if (texCoord.x >= uint(params.width) || texCoord.y >= uint(params.height)) return;

                float2 pos = float2(texCoord) + 0.5;
                float2 center = float2(params.x, params.y);
                float2 delta = pos - center;
                if (abs(delta.x) > params.radius || abs(delta.y) > params.radius) return;

                // Footprint — textured (brushStampTextured) or round (brushStamp).
                float pixelWidth = 1.0 / max(params.radius, 1.0);
                float shapeAlpha = 0.0;
                float aa = 0.0;
                float dist = 0.0;
                if (params.hasShape) {
                    float cosR = cos(-params.rotation);
                    float sinR = sin(-params.rotation);
                    float2 rotated = float2(
                        delta.x * cosR - delta.y * sinR,
                        delta.x * sinR + delta.y * cosR
                    );
                    float2 shaped = float2(rotated.x, rotated.y / max(params.roundness, 0.001));
                    if (params.flipX != 0) shaped.x = -shaped.x;
                    if (params.flipY != 0) shaped.y = -shaped.y;
                    float2 uv = shaped / (params.radius * 2.0) + 0.5;
                    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return;
                    constexpr sampler shapeSampler(coord::normalized,
                                                   address::clamp_to_edge,
                                                   filter::linear,
                                                   mip_filter::linear);
                    float texelsPerPixel = float(max(params.shapeW, params.shapeH))
                                         / max(params.radius * 2.0, 1.0);
                    bool heightField = (params.hasGrain && params.grainApply == 1);
                    float shapeLod = heightField
                        ? max(0.0, log2(texelsPerPixel) + 0.25)
                        : max(0.0, log2(texelsPerPixel) - 1.0);
                    float duv = 0.25 / max(params.radius * 2.0, 1.0);
                    shapeAlpha = 0.25 * (
                        shapeTex.sample(shapeSampler, uv + float2(-duv, -duv), level(shapeLod)).r +
                        shapeTex.sample(shapeSampler, uv + float2( duv, -duv), level(shapeLod)).r +
                        shapeTex.sample(shapeSampler, uv + float2(-duv,  duv), level(shapeLod)).r +
                        shapeTex.sample(shapeSampler, uv + float2( duv,  duv), level(shapeLod)).r);
                    float contrast = 1.0 + params.hardness * 9.0;
                    shapeAlpha = clamp(pow(shapeAlpha, 1.0 / contrast), 0.0, 1.0);
                    dist = length(shaped);
                    aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, dist / params.radius);
                } else {
                    dist = length(delta);
                    if (dist > params.radius) return;
                    float t = dist / params.radius;
                    float falloffWidth = max(1.0 - params.hardness, 0.001);
                    float falloffT = clamp((t - params.hardness) / falloffWidth, 0.0, 1.0);
                    shapeAlpha = 1.0 - smoothstep(0.0, 1.0, falloffT);
                    aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
                }
                float falloff = shapeAlpha * aa;

                // `existing` = the dragged canvas (wetBase), `dep` = the stroke's
                // own paint so far (the transparent stroke buffer; .a is the
                // coverage). The canvas under the brush is over(dep, existing).
                float4 existing = wet.read(texCoord);
                float4 dep = depositTex.read(texCoord);
                // What was under the brush BEFORE this dab: the pickup reads
                // this, not the dab's own fresh deposit (a loaded brush over wet
                // red must take up the red, not its own blue).
                float so = saturate(params.strokeOpacity);
                float4 preDab = dep * so + existing * (1.0 - dep.a * so);
                float pen = saturate(params.opacity);

                // Grain — same policies as the stamp kernels; the stroke's
                // coverage is the wear the height model reads.
                float grainMul = 1.0;
                bool heightGrain = false;
                float envOpacity = params.opacity;
                float depositMul = params.hasShape ? shapeAlpha : 1.0;
                float stampAlpha = params.a * params.opacity * falloff;
                if (params.hasGrain) {
                    if (params.grainApply == 1) {
                        float g = sampleGrainLod(
                            grainTex, pos,
                            params.grainMode, params.grainScale, params.grade,
                            params.grainDetail,
                            params.grainW, params.grainH,
                            params.grainOffsetX, params.grainOffsetY,
                            float2(params.x, params.y), params.grainMovement
                        );
                        float lift = 1.8 * pen;
                        if (params.buildup > 0.0) {
                            float bite = pow(hash01(uint2(0u, 0u), params.x, params.y),
                                             3.0 / max(params.buildup * (0.5 + pen), 0.05));
                            float gate = 0.15 + 0.85 * smoothstep(0.0, 0.25, dep.a);
                            float biteRadial = 1.0 - saturate(dist / params.radius);
                            lift += 0.15 * bite * gate * (0.4 + 0.6 * g) * biteRadial * biteRadial;
                        }
                        float dmin = (params.grainDepthMin < 0.0) ? params.grainDepth : params.grainDepthMin;
                        float depth = mix(params.grainDepth, dmin, smoothstep(0.7, 1.0, pen));
                        float shapeMask = params.hasShape ? smoothstep(0.15, 0.45, shapeAlpha) : 1.0;
                        grainMul = saturate(lift - (1.0 - g) * depth) * shapeMask;
                        stampAlpha = params.a * (params.hasShape ? aa : falloff) * grainMul;
                        envOpacity = 1.0;
                        heightGrain = true;
                    } else {
                        float g = sampleGrainLod(
                            grainTex, pos,
                            params.grainMode, params.grainScale, params.grade,
                            params.grainDetail,
                            params.grainW, params.grainH,
                            params.grainOffsetX, params.grainOffsetY,
                            float2(params.x, params.y), params.grainMovement
                        );
                        grainMul = mix(1.0, g, params.grainDepth);
                        stampAlpha *= grainMul;
                        depositMul *= grainMul;
                    }
                }

                float maskMul = 1.0;
                if (params.hasMask) {
                    maskMul = maskTex.read(texCoord).r;
                }
                stampAlpha *= maskMul;
                // Deposit ceiling: the un-grained envelope (textured = the quad
                // envelope so scrubbing fills the tip's own speckle).
                float ceilAlpha = params.a * envOpacity * (params.hasShape ? aa : falloff) * maskMul;
                float depositA = 0.0;
                if (params.buildup > 0.0 && !heightGrain) {
                    depositA = ceilAlpha * max(depositMul, 0.05) * params.buildup;
                }

                // Per-pixel strength of the wet actions: footprint x pressure.
                float footprint = falloff * maskMul * pen;

                // 1. Soften — both the dragged canvas and the stroke's own paint,
                // which is a blur of their composite (compositing is linear).
                if (params.blurRadius > 0.0 && footprint > 0.0) {
                    float4 soft = wetSampleBox(wetSnap, int2(texCoord), params.blurRadius,
                                               params.width, params.height);
                    existing = mix(existing, soft, footprint);
                    float4 softDep = wetSampleBox(depSnap, int2(texCoord), params.blurRadius,
                                                  params.width, params.height);
                    dep = mix(dep, softDep, footprint);
                }

                // 2. The brush buffer — the paint on the bristles. Dab-relative:
                // texel (bc) always sits at the same offset from the dab
                // centre. Fresh brush colour loads into it first (p.fresh),
                // then what it holds is stamped onto the canvas (the drag), and
                // step 3 lays ITS colour: a loaded brush dragged through wet red
                // lays a blue-red mix that trails back to blue as fresh paint
                // keeps loading.
                float3 brushCol = float3(params.r, params.g, params.b);
                int2 bc = int2(texCoord) - int2(params.bufOriginX, params.bufOriginY);
                bool inBuf = bc.x >= 0 && bc.y >= 0 && bc.x < params.bufSize && bc.y < params.bufSize;
                // The buffer holds PICKED-UP canvas paint only (its alpha = how
                // loaded the bristles are with it). Fresh paint DISPLACES it and
                // reaches the canvas only through the coverage-capped deposit,
                // so brush Opacity and the Glaze cap still bound a wet stroke.
                float4 carried = inBuf ? pickupBuf.read(uint2(bc)) : float4(0.0);
                float carriedRef = inBuf ? pickupRef.read(uint2(bc)).r : 0.0;
                if (params.fresh > 0.0) {
                    carried *= (1.0 - saturate(params.fresh));
                    carriedRef *= (1.0 - saturate(params.fresh));
                }
                if (params.stampStrength > 0.0 && inBuf && footprint > 0.0 && carriedRef > 1e-4) {
                    // The drag lands on the dragged canvas; the stroke's own paint
                    // thins by the same amount so the composite moves as one and
                    // the coverage cap lets it be re-laid with the current load.
                    float amt = saturate(params.stampStrength * footprint);
                    // The buffer is a LOAD - an EMA of the canvas under the brush
                    // that `fresh` scales down every dab - so its alpha reads
                    // lower than the coverage it sampled, and lerping the canvas
                    // toward it drags in transparency the layer never had (#668:
                    // ~210/255 across a stroke's interior on an opaque layer).
                    // Divide by `carriedRef`, the load a FULLY OPAQUE canvas
                    // would have left under the same history of rates, and what
                    // remains is exactly what the bristles sampled: the
                    // coverage-weighted average of the canvas, premultiplied, so
                    // real transparency is still dragged (pull still eats a real
                    // edge) and none is invented.
                    //
                    // #682: #668 divided by the closed-form STEADY STATE of this
                    // dab's rates instead, which is the same number only while
                    // the rates hold still. They do not: a jittered pull moves
                    // them every dab, and so does the dab size under pressure
                    // (through `travel`, and the falloff each buffer texel sees).
                    // Every move left the buffer off the state it was divided
                    // by. A texel that has picked nothing up (carriedRef ~ 0)
                    // drags nothing, rather than dragging an empty load in as
                    // transparency.
                    float4 sampled = saturate(carried / carriedRef);
                    existing = mix(existing, sampled, amt);
                    dep *= (1.0 - amt);
                }
                // Deposit colour = the brush LOAD's average colour (a 5x5
                // stratified read of the buffer over the dab), not this texel's:
                // the coverage cap fixes a pixel's colour at first touch, where
                // the leading texels carry the least, so per-texel colour reads
                // as fresh paint over a faint smear. Averaging is Krita's
                // "dulling" smudge: the whole dab lays the mixed load.
                float3 depositCol = brushCol;
                {
                    float4 acc = float4(0.0);
                    float2 bufCenter = float2(params.bufSize) * 0.5;
                    float step = max(params.radius * 0.4, 1.0);
                    for (int j = -2; j <= 2; j++) {
                        for (int i = -2; i <= 2; i++) {
                            int2 t = int2(floor(bufCenter + float2(float(i), float(j)) * step));
                            t = clamp(t, int2(0), int2(params.bufSize - 1));
                            // Snapshot: these central texels are written by other
                            // threads' pickup writes in this same dispatch.
                            acc += pickupSnap.read(uint2(t));
                        }
                    }
                    if (params.fresh > 0.0) acc *= (1.0 - saturate(params.fresh));
                    // Take-up by how loaded the bristles are with picked-up paint.
                    if (acc.a > 1e-3) depositCol = mix(brushCol, acc.rgb / acc.a, saturate(acc.a / 25.0));
                }
                // Wet-into-wet: the paint being laid mixes with the paint
                // already under it by pull x its alpha (at tight spacing the
                // brush overlaps its own trail, so without this it only ever
                // picks up its own fresh colour).
                if (params.pull > 0.0 && preDab.a > 1e-3) {
                    depositCol = mix(depositCol, preDab.rgb / preDab.a,
                                     saturate(params.pull) * saturate(preDab.a));
                }

                // 3. Deposit — into the stroke buffer, capped by the stroke's
                // coverage rules so Glaze stays flat within a stroke.
                float depScale = saturate(params.deposit);
                float cov = dep.a;
                if (depScale > 0.0 && (stampAlpha > 0.0 || depositA > 0.0)) {
                    float newCov = wetCoverageStep(cov, stampAlpha * depScale, ceilAlpha * depScale,
                                                   depositA * depScale,
                                                   params.renderingMode, params.opacity);
                    // The coverage increment as a Porter-Duff over amount: a
                    // pixel already at coverage c that must reach c' takes
                    // (c' - c) / (1 - c) of fresh paint.
                    float inc = (newCov > cov) ? saturate((newCov - cov) / max(1.0 - cov, 1e-4)) : 0.0;
                    if (inc > 0.0) {
                        dep = float4(depositCol * inc, inc) + dep * (1.0 - inc);
                    }
                }

                wet.write(existing, texCoord);
                depositTex.write(dep, texCoord);

                // 4. Pickup — the brush takes on what is now under it. Selection:
                // never pick up from outside it (see brushSmudge's source mask).
                if (inBuf) {
                    float4 nb = carried;
                    float nr = carriedRef;
                    if (params.pickup > 0.0) {
                        float take = saturate(params.pickup * falloff * maskMul);
                        nb = mix(nb, preDab, take);
                        // The reference takes the same step toward full coverage.
                        nr = mix(nr, 1.0, take);
                    }
                    pickupBuf.write(nb, uint2(bc));
                    pickupRef.write(float4(nr, 0.0, 0.0, 0.0), uint2(bc));
                }
            }

            struct BrushCloneParams {
                float curX, curY;        // target dab center
                float offX, offY;        // clone offset: srcPos = pos - (offX, offY)
                float radius;            // dab radius
                float hardness;          // 0 = soft falloff, 1 = hard edge
                float opacity;           // per-dab moderator (pressure/flow)
                int width, height;       // destination texture dimensions
                int srcWidth, srcHeight; // source texture dimensions
                int originX, originY;    // dispatch region origin
                int hasMask;             // see BrushSmudgeParams::hasMask
            };

            // Clone stamp: for each pixel within a circular dab at (curX, curY),
            // sample the SEPARATE source texture at a fixed offset (pos - off)
            // and stamp it over the existing pixel by falloff*opacity. The
            // source texture is the pre-stroke snapshot (or another layer), so
            // overlapping source/destination never feed back. See brushSmudge
            // for the falloff math.
            kernel void brushClone(
                texture2d<float, access::read_write> canvas [[texture(0)]],
                texture2d<float, access::read> sourceTex [[texture(1)]],
                texture2d<float, access::read> maskTex [[texture(2)]],
                constant BrushCloneParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                uint2 texCoord = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                if (texCoord.x >= uint(params.width) || texCoord.y >= uint(params.height)) return;

                float2 pos = float2(texCoord) + 0.5;
                float2 cur = float2(params.curX, params.curY);
                float2 delta = pos - cur;
                float dist = length(delta);
                if (dist > params.radius) return;

                // Hardness falloff (matches brushStamp / brushSmudge)
                float t = dist / params.radius;
                float falloffWidth = max(1.0 - params.hardness, 0.001);
                float falloffT = clamp((t - params.hardness) / falloffWidth, 0.0, 1.0);
                float shape = 1.0 - smoothstep(0.0, 1.0, falloffT);
                float pixelWidth = 1.0 / max(params.radius, 1.0);
                float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
                float falloff = shape * aa;

                // Fixed-offset source sample from the separate source texture.
                float2 srcPos = pos - float2(params.offX, params.offY);
                int2 srcCoord = int2(floor(srcPos));
                srcCoord.x = clamp(srcCoord.x, 0, params.srcWidth - 1);
                srcCoord.y = clamp(srcCoord.y, 0, params.srcHeight - 1);
                float4 sampled = sourceTex.read(uint2(srcCoord));
                float4 existing = canvas.read(texCoord);

                float blendAmount = clamp(params.opacity * falloff, 0.0, 1.0);

                // Selection mask clips the WRITE side: clone only paints inside
                // the selection. The source side is unmasked (clone may sample
                // from anywhere).
                if (params.hasMask) {
                    float destMask = maskTex.read(texCoord).r;
                    blendAmount *= destMask;
                }

                float4 result = existing * (1.0 - blendAmount) + sampled * blendAmount;
                canvas.write(result, texCoord);
            }

            struct BrushHealParams {
                float curX, curY;        // target dab center
                float offX, offY;        // clone offset: srcPos = pos - (offX, offY)
                float radius;            // dab radius
                float hardness;          // 0 = soft falloff, 1 = hard edge
                float opacity;           // per-dab moderator (pressure/flow)
                int width, height;       // destination texture dimensions
                int srcWidth, srcHeight; // source/blurred texture dimensions
                int originX, originY;    // dispatch region origin
                int hasMask;             // see BrushSmudgeParams::hasMask
            };

            // Healing brush (Tier A): tone-matched clone. Keeps the source's
            // high-frequency detail and swaps its low-frequency tone for the
            // destination's, using a pre-blurred snapshot:
            //   healed = sharp(src) - blurred(src) + blurred(dest)
            // so a sampled patch blends into the surrounding tone seamlessly.
            kernel void brushHeal(
                texture2d<float, access::read_write> canvas [[texture(0)]],
                texture2d<float, access::read> sourceTex [[texture(1)]],
                texture2d<float, access::read> blurredTex [[texture(2)]],
                texture2d<float, access::read> maskTex [[texture(3)]],
                constant BrushHealParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                uint2 texCoord = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                if (texCoord.x >= uint(params.width) || texCoord.y >= uint(params.height)) return;

                float2 pos = float2(texCoord) + 0.5;
                float2 cur = float2(params.curX, params.curY);
                float2 delta = pos - cur;
                float dist = length(delta);
                if (dist > params.radius) return;

                float t = dist / params.radius;
                float falloffWidth = max(1.0 - params.hardness, 0.001);
                float falloffT = clamp((t - params.hardness) / falloffWidth, 0.0, 1.0);
                float shape = 1.0 - smoothstep(0.0, 1.0, falloffT);
                float pixelWidth = 1.0 / max(params.radius, 1.0);
                float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
                float falloff = shape * aa;

                // Source sample at the fixed clone offset.
                float2 srcPos = pos - float2(params.offX, params.offY);
                int2 srcCoord = int2(floor(srcPos));
                srcCoord.x = clamp(srcCoord.x, 0, params.srcWidth - 1);
                srcCoord.y = clamp(srcCoord.y, 0, params.srcHeight - 1);
                int2 dstCoord = int2(int(texCoord.x), int(texCoord.y));
                dstCoord.x = clamp(dstCoord.x, 0, params.srcWidth - 1);
                dstCoord.y = clamp(dstCoord.y, 0, params.srcHeight - 1);

                float4 sharp   = sourceTex.read(uint2(srcCoord));
                float4 loSrc   = blurredTex.read(uint2(srcCoord));
                float4 loDest  = blurredTex.read(uint2(dstCoord));
                float4 existing = canvas.read(texCoord);

                // Tone-transfer: source detail, destination tone. Preserve the
                // source alpha so transparent source stays transparent.
                float4 healed = clamp(sharp - loSrc + loDest, 0.0, 1.0);
                healed.a = sharp.a;

                float blendAmount = clamp(params.opacity * falloff, 0.0, 1.0);
                if (params.hasMask) {
                    float destMask = maskTex.read(texCoord).r;
                    blendAmount *= destMask;
                }

                float4 result = existing * (1.0 - blendAmount) + healed * blendAmount;
                canvas.write(result, texCoord);
            }

            struct PoissonHealParams {
                float offX, offY;        // clone offset: source = snapshot at p - off
                int x0, y0, x1, y1;      // bbox (inclusive); interior is strictly inside
                int width, height;       // texture dimensions
            };

            // One Jacobi iteration of Poisson seamless cloning (#340): solve
            // laplacian(f) = laplacian(source) inside the bbox interior, with f
            // pinned to the destination (snapshot) on the boundary. The source
            // is the snapshot sampled at the clone offset. Ping-pong N times.
            kernel void poissonHealStep(
                texture2d<float, access::read> prev [[texture(0)]],
                texture2d<float, access::write> outTex [[texture(1)]],
                texture2d<float, access::read> snapshot [[texture(2)]],
                constant PoissonHealParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                int x = int(gid.x) + params.x0;
                int y = int(gid.y) + params.y0;
                if (x > params.x1 || y > params.y1) return;
                uint2 p = uint2(uint(x), uint(y));

                // Boundary / outside the interior: pin to the destination.
                bool interior = (x > params.x0 && x < params.x1 && y > params.y0 && y < params.y1);
                if (!interior) {
                    outTex.write(snapshot.read(p), p);
                    return;
                }

                int W = params.width, H = params.height;
                int sx = x - int(params.offX);
                int sy = y - int(params.offY);
                float4 sC = snapshot.read(uint2(uint(clamp(sx,   0, W - 1)), uint(clamp(sy,   0, H - 1))));
                float4 sL = snapshot.read(uint2(uint(clamp(sx-1, 0, W - 1)), uint(clamp(sy,   0, H - 1))));
                float4 sR = snapshot.read(uint2(uint(clamp(sx+1, 0, W - 1)), uint(clamp(sy,   0, H - 1))));
                float4 sU = snapshot.read(uint2(uint(clamp(sx,   0, W - 1)), uint(clamp(sy-1, 0, H - 1))));
                float4 sD = snapshot.read(uint2(uint(clamp(sx,   0, W - 1)), uint(clamp(sy+1, 0, H - 1))));
                float4 lapG = 4.0 * sC - sL - sR - sU - sD;

                float4 fL = prev.read(uint2(uint(x - 1), uint(y)));
                float4 fR = prev.read(uint2(uint(x + 1), uint(y)));
                float4 fU = prev.read(uint2(uint(x), uint(y - 1)));
                float4 fD = prev.read(uint2(uint(x), uint(y + 1)));

                float4 res = (fL + fR + fU + fD + lapG) * 0.25;
                res = clamp(res, 0.0, 1.0);
                res.a = snapshot.read(p).a;
                outTex.write(res, p);
            }

            kernel void rotateTexture90(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant int& clockwise [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]])
            {
                uint outW = output.get_width();
                uint outH = output.get_height();
                if (gid.x >= outW || gid.y >= outH) return;

                uint2 srcCoord;
                if (clockwise) {
                    // CW: output(x,y) = input(y, H_out - 1 - x) where H_out = input width
                    srcCoord = uint2(gid.y, outW - 1 - gid.x);
                } else {
                    // CCW: output(x,y) = input(W_out - 1 - y, x) where W_out = input height
                    srcCoord = uint2(outH - 1 - gid.y, gid.x);
                }

                output.write(input.read(srcCoord), gid);
            }

            // Resize with a BOX filter on minification (#570).
            //
            // A single bilinear tap reads 2x2 texels no matter the ratio, so
            // downscaling 1024 -> 64 sampled 4 of every 256 source texels and
            // threw away 15/16 of the image: a period-3 stripe pattern came out
            // with min=0 max=128 (full-range aliasing) where a correct filter
            // gives a uniform 85. That is destructive rather than merely soft,
            // and the user-facing canvas-resize action goes through here.
            //
            // Magnification is unchanged - bilinear is correct there, and a box
            // over a sub-texel footprint would just blur.
            //
            // The tap count is capped per axis so an extreme ratio stays
            // bounded; past the cap the taps spread evenly across the full
            // footprint, which is a fair stochastic-free approximation rather
            // than a return to point sampling.
            kernel void resizeTexture(
                texture2d<float, access::sample> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                sampler samp [[sampler(0)]],
                uint2 gid [[thread_position_in_grid]])
            {
                uint outW = output.get_width();
                uint outH = output.get_height();
                if (gid.x >= outW || gid.y >= outH) return;

                float srcW = float(input.get_width());
                float srcH = float(input.get_height());
                float ratioX = srcW / float(outW);
                float ratioY = srcH / float(outH);

                // Pure magnification (or 1:1) on both axes: one bilinear tap.
                if (ratioX <= 1.0f && ratioY <= 1.0f) {
                    float2 uv = float2((float(gid.x) + 0.5f) / float(outW),
                                       (float(gid.y) + 0.5f) / float(outH));
                    output.write(input.sample(samp, uv), gid);
                    return;
                }

                const int kMaxTaps = 16;
                int tapsX = clamp(int(ceil(ratioX)), 1, kMaxTaps);
                int tapsY = clamp(int(ceil(ratioY)), 1, kMaxTaps);

                // Source footprint of this output texel, in source pixels.
                float x0 = float(gid.x) * ratioX;
                float y0 = float(gid.y) * ratioY;

                float4 sum = float4(0.0);
                for (int ty = 0; ty < tapsY; ty++) {
                    // Sample at tap CENTRES across the footprint, so the
                    // weights are uniform and the result is a true box mean.
                    float sy = y0 + (float(ty) + 0.5f) * (ratioY / float(tapsY));
                    for (int tx = 0; tx < tapsX; tx++) {
                        float sx = x0 + (float(tx) + 0.5f) * (ratioX / float(tapsX));
                        sum += input.sample(samp, float2(sx / srcW, sy / srcH));
                    }
                }
                output.write(sum / float(tapsX * tapsY), gid);
            }

            // Separable Gaussian blur for compositing layers (inline, on frame command buffer)
            // direction: 0 = horizontal, 1 = vertical
            struct SeparableBlurParams {
                int direction;   // 0 = horizontal, 1 = vertical
                float sigma;     // Gaussian sigma
                int kernelRadius; // Half-width of kernel
                // Region (live-preview effects): only [origin, origin+region)
                // is written; regionW/H <= 0 means the whole texture.
                int originX, originY;
                int regionW, regionH;
                int wrap; // Blur's Edges: 0 clamps at the image edge, 1 wraps round
            };

            kernel void separableGaussianBlur(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant SeparableBlurParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]])
            {
                uint w = input.get_width();
                uint h = input.get_height();
                if (params.regionW > 0 && params.regionH > 0) {
                    if (gid.x >= uint(params.regionW) || gid.y >= uint(params.regionH)) return;
                    gid = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                }
                if (gid.x >= w || gid.y >= h) return;

                float sigma = params.sigma;
                int radius = params.kernelRadius;
                float twoSigmaSq = 2.0f * sigma * sigma;

                float4 acc = float4(0.0f);
                float weightSum = 0.0f;

                for (int i = -radius; i <= radius; i++) {
                    int2 samplePos;
                    if (params.direction == 0) {
                        int sx = int(gid.x) + i;
                        sx = params.wrap != 0 ? ((sx % int(w)) + int(w)) % int(w) : clamp(sx, 0, int(w) - 1);
                        samplePos = int2(sx, int(gid.y));
                    } else {
                        int sy = int(gid.y) + i;
                        sy = params.wrap != 0 ? ((sy % int(h)) + int(h)) % int(h) : clamp(sy, 0, int(h) - 1);
                        samplePos = int2(int(gid.x), sy);
                    }
                    float weight = exp(-float(i * i) / twoSigmaSq);
                    acc += input.read(uint2(samplePos)) * weight;
                    weightSum += weight;
                }

                output.write(acc / weightSum, gid);
            }

            // ============================================================
            // Channel Split shader
            // ============================================================

            struct ChannelSplitParams {
                int width;
                int height;
            };

            kernel void applyChannelSplit(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> outR [[texture(1)]],
                texture2d<float, access::write> outG [[texture(2)]],
                texture2d<float, access::write> outB [[texture(3)]],
                texture2d<float, access::write> outA [[texture(4)]],
                constant ChannelSplitParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 pixel = input.read(gid);

                // Unpack premultiplied to get true color values
                float3 color = pixel.a > 0.001 ? pixel.rgb / pixel.a : float3(0.0);

                // Each channel as grayscale (R=G=B=channel, A=1.0)
                outR.write(float4(color.r, color.r, color.r, 1.0), gid);
                outG.write(float4(color.g, color.g, color.g, 1.0), gid);
                outB.write(float4(color.b, color.b, color.b, 1.0), gid);
                outA.write(float4(pixel.a, pixel.a, pixel.a, 1.0), gid);
            }

            // ============================================================
            // Channel Merge shader
            // ============================================================

            struct ChannelMergeParams {
                int width;
                int height;
            };

            kernel void applyChannelMerge(
                texture2d<float, access::read> inR [[texture(0)]],
                texture2d<float, access::read> inG [[texture(1)]],
                texture2d<float, access::read> inB [[texture(2)]],
                texture2d<float, access::read> inA [[texture(3)]],
                texture2d<float, access::write> output [[texture(4)]],
                constant ChannelMergeParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                // Read R channel from each input, clamping to input bounds
                uint2 rCoord = uint2(min(gid.x, inR.get_width() - 1), min(gid.y, inR.get_height() - 1));
                uint2 gCoord = uint2(min(gid.x, inG.get_width() - 1), min(gid.y, inG.get_height() - 1));
                uint2 bCoord = uint2(min(gid.x, inB.get_width() - 1), min(gid.y, inB.get_height() - 1));
                uint2 aCoord = uint2(min(gid.x, inA.get_width() - 1), min(gid.y, inA.get_height() - 1));

                float r = inR.read(rCoord).r;
                float g = inG.read(gCoord).r;
                float b = inB.read(bCoord).r;
                float a = inA.read(aCoord).r;

                // Output as premultiplied RGBA
                output.write(float4(r * a, g * a, b * a, a), gid);
            }

            // ============================================================
            // Tile shader
            // ============================================================

            struct TileParams {
                int repeatX;
                int repeatY;
                int mirror;
                int pad;
                float offsetX;
                float offsetY;
                int width;
                int height;
            };

            kernel void applyTile(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant TileParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                int srcWidth = int(input.get_width());
                int srcHeight = int(input.get_height());

                // Tile-space coordinates. The offset is SUBTRACTED from the
                // sampled coordinate, so +X moves the content right and +Y
                // down, like Transform's translate (#718).
                float tx = (float(gid.x) / float(params.width)) * float(params.repeatX) - params.offsetX;
                float ty = (float(gid.y) / float(params.height)) * float(params.repeatY) - params.offsetY;

                // Get integer tile index
                int tileIdxX = int(floor(tx));
                int tileIdxY = int(floor(ty));

                // Fractional position within tile
                float fx = tx - float(tileIdxX);
                float fy = ty - float(tileIdxY);
                if (fx < 0.0) fx += 1.0;
                if (fy < 0.0) fy += 1.0;

                // Mirror alternate tiles
                if (params.mirror != 0) {
                    if (((tileIdxX % 2) + 2) % 2 == 1) {
                        fx = max(0.0f, 1.0f - fx - float(params.repeatX) / float(params.width));
                    }
                    if (((tileIdxY % 2) + 2) % 2 == 1) {
                        fy = max(0.0f, 1.0f - fy - float(params.repeatY) / float(params.height));
                    }
                }

                // Sample source pixel (nearest neighbor)
                int sx = min(int(fx * float(srcWidth)), srcWidth - 1);
                int sy = min(int(fy * float(srcHeight)), srcHeight - 1);

                output.write(input.read(uint2(sx, sy)), gid);
            }

            // ============================================================
            // Gradient Map shader
            // ============================================================

            struct GradientMapParams {
                int width;
                int height;
                int stopCount;
                int pad;
                float4 stops[32]; // (position, r, g, b) in 0-1 range
                float4 alphas[8]; // stop i's alpha at alphas[i / 4][i % 4] (#1212)
            };

            // Stop i premultiplied: (r, g, b) * a, a.
            static inline float4 gradientMapStop(constant GradientMapParams& params, int i) {
                float a = params.alphas[i / 4][i % 4];
                return float4(params.stops[i].yzw * a, a);
            }

            kernel void applyGradientMap(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant GradientMapParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 pixel = input.read(gid);

                // Unpack premultiplied
                float3 color = pixel.a > 0.001 ? pixel.rgb / pixel.a : float3(0.0);

                // Compute luminance
                float lum = 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;

                // Sample the gradient premultiplied, as the Gradient node does
                // (#578): the stops' alpha is part of the colour (#1212).
                float4 grad = float4(0.0);
                if (params.stopCount == 1) {
                    grad = gradientMapStop(params, 0);
                } else if (params.stopCount >= 2) {
                    if (lum <= params.stops[0].x) {
                        grad = gradientMapStop(params, 0);
                    } else if (lum >= params.stops[params.stopCount - 1].x) {
                        grad = gradientMapStop(params, params.stopCount - 1);
                    } else {
                        grad = gradientMapStop(params, params.stopCount - 1);
                        for (int i = 0; i < params.stopCount - 1; i++) {
                            if (lum >= params.stops[i].x && lum <= params.stops[i + 1].x) {
                                float range = params.stops[i + 1].x - params.stops[i].x;
                                float t = range > 0.0 ? (lum - params.stops[i].x) / range : 0.0;
                                grad = mix(gradientMapStop(params, i), gradientMapStop(params, i + 1), t);
                                break;
                            }
                        }
                    }
                }

                // Premultiplied out, scaled by the input's alpha. Opaque stops
                // give (colour * pixel.a, pixel.a), as before #1212.
                output.write(grad * pixel.a, gid);
            }

            // ============================================================
            // Flood Fill to Random Grayscale shader
            // ============================================================
            // Per-pixel: hash the input's (R,G,B) with `seed`, sample a
            // gray value from [bias - range/2, bias + range/2] clamped to
            // [0,1]. Alpha == 0 -> transparent black. Preserves FloodFill's
            // "same RGB in -> same gray out" contract: identical input
            // keys deterministically map to identical output values.
            //
            // Replaces a JS CPU pixel loop in
            // js/src/nodes/filters/floodFillToRandomGrayscale. Numeric
            // output may differ from the CPU fallback (which uses
            // Math.imul + float-int coercion); both paths satisfy the
            // same contract.

            struct FloodFillRandomGrayscaleParams {
                int   width;
                int   height;
                float bias;
                float range;
                uint  seed;
                uint  _pad0;
                uint  _pad1;
                uint  _pad2;
            };

            static inline uint mulberry32_next(thread uint& s) {
                s = s + 0x6D2B79F5u;
                uint t = (s ^ (s >> 15)) * (1u | s);
                t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
                return t ^ (t >> 14);
            }

            kernel void applyFloodFillRandomGrayscale(
                texture2d<float, access::read>  input  [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant FloodFillRandomGrayscaleParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 pixel = input.read(gid);

                // Alpha == 0 means "no component" per the FloodFill contract.
                if (pixel.a < (0.5 / 255.0)) {
                    output.write(float4(0.0, 0.0, 0.0, 0.0), gid);
                    return;
                }

                // Recover 0..255 byte values for a stable hash key.
                uint r = uint(pixel.r * 255.0 + 0.5);
                uint g = uint(pixel.g * 255.0 + 0.5);
                uint b = uint(pixel.b * 255.0 + 0.5);
                uint key = (r << 16) | (g << 8) | b;

                // Mulberry32 contract: discard first, use second sample.
                uint state = (params.seed * 0xF3A1u) ^ (key * 0x9E3779B1u);
                mulberry32_next(state);
                uint r1 = mulberry32_next(state);

                float rand01 = float(r1) / 4294967296.0;
                float lo     = params.bias - params.range * 0.5;
                float v      = clamp(lo + rand01 * params.range, 0.0, 1.0);

                output.write(float4(v, v, v, 1.0), gid);
            }

            // ============================================================
            // computeKeyStats (#503): per-key stats over an RGB-keyed ID
            // map (flood-fill regions). Open-addressed hash table in a
            // device buffer; layout per slot (10 u32 cells):
            //   [key, count, sumXlo, sumXhi, sumYlo, sumYhi,
            //    minX, minY, maxX, maxY]
            // preceded by a 2-cell header [distinctCount, overflowFlag].
            // Slot key sentinel = 0xFFFFFFFF (valid keys are 24-bit).
            // u64 sums via lo/hi u32 pairs with carry detection (fetch_add
            // returns the ORIGINAL value, so a carry is old > max - x).
            // Integer atomics only, so results are platform-exact.

            #define KEYSTATS_SLOTS 512u
            #define KEYSTATS_CELLS 10u
            #define KEYSTATS_MAX_PROBES 64u
            #define KEYSTATS_EMPTY 0xFFFFFFFFu

            kernel void computeKeyStats(
                texture2d<float, access::read> keyMap [[texture(0)]],
                device atomic_uint* table [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= keyMap.get_width() || gid.y >= keyMap.get_height()) return;
                float4 c = keyMap.read(gid);
                uint a = uint(round(c.a * 255.0));
                if (a == 0u) return;
                uint r = uint(round(c.r * 255.0));
                uint g = uint(round(c.g * 255.0));
                uint b = uint(round(c.b * 255.0));
                uint key = (r << 16) | (g << 8) | b;

                uint slot = (key * 2654435761u) % KEYSTATS_SLOTS;
                for (uint probe = 0u; probe < KEYSTATS_MAX_PROBES; probe++) {
                    device atomic_uint* keyCell = &table[2u + slot * KEYSTATS_CELLS];
                    uint existing = atomic_load_explicit(keyCell, memory_order_relaxed);
                    // MSL only has the WEAK compare-exchange, which can fail
                    // spuriously. Advancing the probe on a spurious failure
                    // could claim a second slot for the same key (splitting
                    // its stats), so retry the SAME slot while it still
                    // reads empty.
                    while (existing == KEYSTATS_EMPTY) {
                        uint expected = KEYSTATS_EMPTY;
                        if (atomic_compare_exchange_weak_explicit(
                                keyCell, &expected, key,
                                memory_order_relaxed, memory_order_relaxed)) {
                            atomic_fetch_add_explicit(&table[0], 1u, memory_order_relaxed);
                            existing = key;
                        } else {
                            existing = expected;  // still EMPTY on spurious failure → retry
                        }
                    }
                    if (existing == key) {
                        device atomic_uint* s = &table[2u + slot * KEYSTATS_CELLS];
                        atomic_fetch_add_explicit(&s[1], 1u, memory_order_relaxed);
                        uint oldX = atomic_fetch_add_explicit(&s[2], gid.x, memory_order_relaxed);
                        if (oldX > 0xFFFFFFFFu - gid.x) atomic_fetch_add_explicit(&s[3], 1u, memory_order_relaxed);
                        uint oldY = atomic_fetch_add_explicit(&s[4], gid.y, memory_order_relaxed);
                        if (oldY > 0xFFFFFFFFu - gid.y) atomic_fetch_add_explicit(&s[5], 1u, memory_order_relaxed);
                        atomic_fetch_min_explicit(&s[6], gid.x, memory_order_relaxed);
                        atomic_fetch_min_explicit(&s[7], gid.y, memory_order_relaxed);
                        atomic_fetch_max_explicit(&s[8], gid.x, memory_order_relaxed);
                        atomic_fetch_max_explicit(&s[9], gid.y, memory_order_relaxed);
                        return;
                    }
                    slot = (slot + 1u) % KEYSTATS_SLOTS;
                }
                // Probe budget exhausted: table too crowded for exact stats.
                atomic_store_explicit(&table[1], 1u, memory_order_relaxed);
            }

            // ============================================================
            // Scatter shader: N stamps -> image + per-instance ID map
            // ============================================================
            // Per output pixel: walk instances in order, src-over blend the
            // stamp into the image, and overwrite the ID buffer wherever the
            // stamp's alpha clears 0.5. Latest-stamp-on-top.
            //
            // RGB storage is straight (not premultiplied), matching the
            // original JS scatter and the downstream brick-wall chain
            // (sdfShape, gradientMap, etc., which all operate on straight
            // RGB with alpha == 1 in practice).
            //
            // Replaces a ~600K-pixel per-stamp CPU composite loop in
            // js/src/nodes/generators/scatter. No instance cap (#1146): the
            // instances ride in a device buffer and each 16x16 threadgroup
            // culls them to its tile cooperatively, keeping their order
            // (the Particles pattern below).

            #define SCATTER_TILE 16
            #define SCATTER_THREADS 256
            #define SCATTER_LIST 1024

            // ============================================================
            // Particles (2026-09): analytic disc / ring / streak spray.
            // Per pixel: coverage = 1 - smoothstep(band*(1-softness), band,
            // dist), ramp never narrower than 1 px. The particle list is a
            // device buffer (thousands OK); each 16x16 threadgroup culls it
            // cooperatively into threadgroup memory in chunks of 256, and the
            // compaction is done serially by thread 0 so the list keeps the
            // original order (the ID map is later-wins). Twin: csApplyParticles
            // in D2DRenderer.cpp. Contract: js/src/nodes/generators/particles.
            // ============================================================
            struct Particle {
                float cx, cy, radius, softness, opacity, rotation, extra;
                float idR, idG, idB, _p0, _p1;
            };
            struct ParticleParams {
                int   outWidth, outHeight, count, shapeType;   // shape 0 disc / 1 ring / 2 streak
                int   blendMode, _q0, _q1, _q2;                 // 0 over / 1 max / 2 add
                float colR, colG, colB, _q3;
                float bgR, bgG, bgB, bgA;
            };
            #define PARTICLE_TILE 16
            #define PARTICLE_THREADS 256
            #define PARTICLE_LIST 1024

            float particleCoverage(Particle q, int shape, float2 p) {
                float2 d = p - float2(q.cx, q.cy);
                float r = max(q.radius, 0.5);
                float dist;
                float band = r;
                if (shape == 2) {
                    float c = cos(q.rotation), s = sin(q.rotation);
                    float2 l = float2(d.x * c + d.y * s, -d.x * s + d.y * c);
                    float halfLen = r * (max(q.extra, 1.0) - 1.0);
                    l.x = max(abs(l.x) - halfLen, 0.0);
                    dist = length(l);
                } else if (shape == 1) {
                    float th = clamp(q.extra, 0.05, 1.0);
                    float halfT = r * th * 0.5;
                    dist = abs(length(d) - (r - halfT));
                    band = halfT;
                } else {
                    dist = length(d);
                }
                float edge1 = band;
                float edge0 = band * (1.0 - clamp(q.softness, 0.0, 1.0));
                if (edge1 - edge0 < 1.0) edge0 = edge1 - 1.0;
                return 1.0 - smoothstep(edge0, edge1, dist);
            }

            kernel void applyParticles(
                texture2d<float, access::write> outImage [[texture(0)]],
                texture2d<float, access::write> outId    [[texture(1)]],
                device const Particle* particles [[buffer(0)]],
                constant ParticleParams& params [[buffer(1)]],
                uint2 gid [[thread_position_in_grid]],
                uint2 tgid [[threadgroup_position_in_grid]],
                uint tindex [[thread_index_in_threadgroup]]
            ) {
                threadgroup uint list[PARTICLE_LIST];
                threadgroup uint listCount;
                threadgroup uchar flags[PARTICLE_THREADS];

                const bool inBounds = gid.x < uint(params.outWidth) && gid.y < uint(params.outHeight);
                const float2 tileMin = float2(tgid) * float(PARTICLE_TILE);
                const float2 tileMax = tileMin + float(PARTICLE_TILE);
                const float2 px = float2(gid) + 0.5;

                float3 outRGB = float3(params.bgR, params.bgG, params.bgB);
                float  outA   = params.bgA;
                float4 idColor = float4(0.0);
                const float3 col = float3(params.colR, params.colG, params.colB);

                if (tindex == 0) listCount = 0;
                threadgroup_barrier(mem_flags::mem_threadgroup);

                const int chunks = (params.count + PARTICLE_THREADS - 1) / PARTICLE_THREADS;
                for (int chunk = 0; chunk < chunks; chunk++) {
                    int i = chunk * PARTICLE_THREADS + int(tindex);
                    uchar hit = 0;
                    if (i < params.count) {
                        Particle q = particles[i];
                        float ext = max(q.radius, 0.5) * (params.shapeType == 2 ? max(q.extra, 1.0) : 1.0) + 1.0;
                        hit = (q.cx + ext >= tileMin.x && q.cx - ext <= tileMax.x &&
                               q.cy + ext >= tileMin.y && q.cy - ext <= tileMax.y) ? 1 : 0;
                    }
                    flags[tindex] = hit;
                    threadgroup_barrier(mem_flags::mem_threadgroup);
                    if (tindex == 0) {
                        uint n = listCount;
                        for (int k = 0; k < PARTICLE_THREADS; k++) {
                            if (flags[k]) list[n++] = uint(chunk * PARTICLE_THREADS + k);
                        }
                        listCount = n;
                    }
                    threadgroup_barrier(mem_flags::mem_threadgroup);
                    // Uniform across the group (listCount read after the barrier).
                    const bool flush = (listCount > uint(PARTICLE_LIST - PARTICLE_THREADS)) || (chunk == chunks - 1);
                    if (flush) {
                        if (inBounds) {
                            const uint n = listCount;
                            for (uint k = 0; k < n; k++) {
                                Particle q = particles[list[k]];
                                float cov = particleCoverage(q, params.shapeType, px);
                                if (cov <= 0.0) continue;
                                float srcA = cov * q.opacity;
                                if (params.blendMode == 1) {
                                    outRGB = max(outRGB, col * srcA);
                                    outA   = srcA + outA * (1.0 - srcA);
                                } else if (params.blendMode == 2) {
                                    outRGB = min(float3(1.0), outRGB + col * srcA);
                                    outA   = min(1.0, outA + srcA);
                                } else {
                                    float newA = srcA + outA * (1.0 - srcA);
                                    if (newA > 0.0) {
                                        outRGB = (col * srcA + outRGB * outA * (1.0 - srcA)) / newA;
                                        outA   = newA;
                                    }
                                }
                                if (cov >= 0.5) idColor = float4(q.idR, q.idG, q.idB, 1.0);
                            }
                        }
                        threadgroup_barrier(mem_flags::mem_threadgroup);
                        if (tindex == 0) listCount = 0;
                        threadgroup_barrier(mem_flags::mem_threadgroup);
                    }
                }

                if (inBounds) {
                    outImage.write(float4(outRGB, outA), gid);
                    outId.write(idColor, gid);
                }
            }

            // ============================================================
            // HSL Adjust shader (reuses rgb2hsl, hsl2rgb, hue2rgb above)
            // ============================================================

            struct HSLAdjustParams {
                float hue;            // hue shift in degrees
                float saturation;     // saturation adjustment (-1 to 1)
                float lightness;      // lightness adjustment (-1 to 1)
                float targetHue;      // center hue (0-360 degrees)
                float targetRange;    // range width (0-180, 180 = all hues)
                float targetFalloff;  // edge softness (0-1)
                int width;
                int height;
            };

            kernel void applyHSLAdjust(
                texture2d<float, access::read> input [[texture(0)]],
                texture2d<float, access::write> output [[texture(1)]],
                constant HSLAdjustParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                float4 pixel = input.read(gid);

                // Unpack premultiplied
                float3 color = pixel.a > 0.001 ? pixel.rgb / pixel.a : float3(0.0);
                color = clamp(color, 0.0, 1.0);

                // Convert to HSL (hue in 0-1 range)
                float3 hsl = rgb2hsl(color);

                // Compute hue targeting weight
                float weight = 1.0;
                if (params.targetRange < 180.0) {
                    float pixelHueDeg = hsl.x * 360.0;
                    float dist = abs(pixelHueDeg - params.targetHue);
                    if (dist > 180.0) dist = 360.0 - dist;

                    if (dist <= params.targetRange) {
                        weight = 1.0;
                    } else {
                        float falloffWidth = params.targetRange * params.targetFalloff;
                        if (falloffWidth <= 0.0 || dist >= params.targetRange + falloffWidth) {
                            weight = 0.0;
                        } else {
                            float t = (dist - params.targetRange) / falloffWidth;
                            weight = 0.5 * (1.0 + cos(t * M_PI_F));
                        }
                    }
                }

                // Apply adjustments
                float newH = hsl.x + (params.hue / 360.0) * weight;
                if (newH < 0.0) newH += 1.0;
                if (newH > 1.0) newH -= 1.0;

                float newS = clamp(hsl.y + params.saturation * weight, 0.0, 1.0);
                float newL = clamp(hsl.z + params.lightness * weight, 0.0, 1.0);

                float3 result = hsl2rgb(float3(newH, newS, newL));
                result = clamp(result, 0.0, 1.0);

                // Repack to premultiplied
                output.write(float4(result * pixel.a, pixel.a), gid);
            }

            // ============================================================
            // Warp shader (displacement map)
            // ============================================================

            struct WarpParams {
                float strength;
                int width;
                int height;
            };

            kernel void applyWarp(
                texture2d<float, access::sample> source [[texture(0)]],
                texture2d<float, access::sample> displacement [[texture(1)]],
                texture2d<float, access::write> output [[texture(2)]],
                constant WarpParams& params [[buffer(0)]],
                sampler texSampler [[sampler(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;

                // Sample displacement with bilinear filtering — handles mismatched
                // source/displacement sizes smoothly (no blocky artifacts).
                float2 uv = (float2(gid) + 0.5) / float2(params.width, params.height);
                float4 dispPixel = displacement.sample(texSampler, uv);

                // Auto-center: use the displacement map's center as neutral reference.
                // Prevents global shift when using a photograph as displacement.
                float4 neutral = displacement.sample(texSampler, float2(0.5, 0.5));
                float offsetX = (dispPixel.r - neutral.r) * 2.0 * params.strength / float(params.width);
                float offsetY = (dispPixel.g - neutral.g) * 2.0 * params.strength / float(params.height);

                output.write(source.sample(texSampler, uv + float2(offsetX, offsetY)), gid);
            }

            // ============================================================
            // Checkerboard shader
            // ============================================================

            struct CheckerboardParams {
                int width, height, cellSize, pad;
                float lr, lg, lb, la;
                float dr, dg, db, da;
            };

            kernel void generateCheckerboard(
                texture2d<float, access::write> output [[texture(0)]],
                constant CheckerboardParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;
                int cx = int(gid.x) / params.cellSize;
                int cy = int(gid.y) / params.cellSize;
                bool isLight = ((cx + cy) % 2) == 0;
                float4 color = isLight
                    ? float4(params.lr, params.lg, params.lb, params.la)
                    : float4(params.dr, params.dg, params.db, params.da);
                output.write(color, gid);
            }

            // ============================================================
            // Wet Edges effect (in-place)
            // ============================================================

            struct WetEdgesParams {
                int width, height;
                float strength;
                int pad;
                int originX, originY;   // region origin (0,0 for the full pass)
                int regionW, regionH;
            };

            // Lattice value noise from the integer hash the brush kernels share
            // (hash01), so both platforms agree to the bit (sin-based hashes
            // do not). Low frequency: one cell per ~16 px.
            static inline float wetEdgesNoise(float2 p, uint salt) {
                float2 uv = p * 0.0625;
                float2 ni = floor(uv);
                float2 nf = uv - ni;
                uint2 i0 = uint2(int2(ni) + int2(4096, 4096));
                float h00 = hash01(i0 + uint2(0u, 0u), float(salt), 0.0);
                float h10 = hash01(i0 + uint2(1u, 0u), float(salt), 0.0);
                float h01 = hash01(i0 + uint2(0u, 1u), float(salt), 0.0);
                float h11 = hash01(i0 + uint2(1u, 1u), float(salt), 0.0);
                float2 sm = nf * nf * (3.0 - 2.0 * nf);
                return mix(mix(h00, h10, sm.x), mix(h01, h11, sm.x), sm.y);
            }

            // Dried-wash outline (Wet Edges). Real watercolor dries DARKER along
            // the wash boundary: pigment migrates outward with the water and
            // settles where the front stops, leaving a thin dense rim and a
            // slightly paler interior. So the rim is a function of DISTANCE to
            // the wash outline, not of local alpha gradients (those fire on
            // every dab seam inside a soft tip and read as blotches). The
            // outline is the thresholded coverage; the distance is estimated
            // with 8 directions x 4 rings of integer offsets, and the ring
            // width / strength wobble with lattice noise so it is a hand-made
            // line, not a stencil. Twin: csWetEdges in D2DRenderer.cpp.
            kernel void wetEdgesApply(
                texture2d<float, access::read> src [[texture(0)]],
                texture2d<float, access::write> dst [[texture(1)]],
                constant WetEdgesParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.regionW) || gid.y >= uint(params.regionH)) return;
                gid = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;
                float4 original = src.read(gid);
                if (original.a < 0.001) {
                    dst.write(original, gid);
                    return;
                }
                int w = params.width;
                int h = params.height;
                float aC = original.a;
                // The wash boundary sits out in the soft fringe (alpha ~0.07):
                // that is where the water front stops and the pigment settles.
                float mC = smoothstep(0.03, 0.12, aC);

                float2 pf = float2(gid);
                float n1 = wetEdgesNoise(pf, 11u);
                float n2 = wetEdgesNoise(pf + float2(37.0, 91.0), 23u);
                // Ring width in px: 2.5 .. 7 with strength, wobbling +-25%.
                float R = (2.5 + 4.5 * params.strength) * mix(0.75, 1.25, n1);

                // Distance to the outline: the first ring (of 4) with any
                // sample outside the wash. Out-of-bounds counts as inside so a
                // wash running off the canvas gets no false rim there.
                // washA: the densest sample seen, the wash the rim forms from.
                float dist = R * 1.25;
                float washA = aC;
                for (int k = 1; k <= 4; k++) {
                    if (dist <= R) break;
                    float r = R * float(k) * 0.25;
                    int ri = max(1, int(floor(r + 0.5)));
                    int rd = max(1, int(floor(float(ri) * 0.7071 + 0.5)));
                    for (int i = 0; i < 8; i++) {
                        int2 o;
                        if      (i == 0) o = int2( ri,  0);
                        else if (i == 1) o = int2( rd,  rd);
                        else if (i == 2) o = int2(  0,  ri);
                        else if (i == 3) o = int2(-rd,  rd);
                        else if (i == 4) o = int2(-ri,  0);
                        else if (i == 5) o = int2(-rd, -rd);
                        else if (i == 6) o = int2(  0, -ri);
                        else             o = int2( rd, -rd);
                        int2 q = int2(gid) + o;
                        float mq = 1.0;
                        if (q.x >= 0 && q.y >= 0 && q.x < w && q.y < h) {
                            float aq = src.read(uint2(q)).a;
                            washA = max(washA, aq);
                            mq = smoothstep(0.03, 0.12, aq);
                        }
                        if (mq < 0.5) dist = min(dist, r);
                    }
                }
                float rim = (dist <= R) ? (1.0 - dist / (R * 1.25)) : 0.0;
                rim *= mC * mix(0.6, 1.2, n2);
                rim = clamp(rim, 0.0, 1.0);
                float interior = mC * (1.0 - rim);

                // Unpremultiplied colour maths: the rim is DENSER (alpha up)
                // and DARKER (Bousseau NPAR 2006 C' = C (1 - (1 - C) d), plus
                // a small linear dim so pure primaries still show it); the
                // interior loses a little pigment to the rim.
                // Alpha: the interior loses a little pigment to the rim; the rim
                // is a DENSE line (a floor, not a percentage of the fringe it
                // sits in); the feather beyond the front shrinks.
                float3 C = original.rgb / max(aC, 1e-4);
                float s = params.strength;
                float aOut = aC * (1.0 - 0.12 * s * interior);
                // Edge pooling: the dried front holds at most (1 + 0.6 s)x the
                // wash it forms from, so a thin wash gets a faint line, not a
                // loaded wash's outline. Loaded washes sit under the cap.
                aOut = max(aOut, min(rim * (0.5 + 0.4 * s) * min(1.0, aC * 12.0), washA * (1.0 + 0.6 * s)));
                aOut *= mix(1.0, 0.35, (1.0 - mC) * s);
                aOut = clamp(aOut, 0.0, 1.0);
                float d = rim * 0.7 * params.strength;
                float dimFactor = rim * 0.25 * params.strength;
                float3 Cd = C * (1.0 - (1.0 - C) * d) * (1.0 - dimFactor);
                dst.write(float4(Cd * aOut, aOut), gid);
            }

            // ============================================================
            // Burnt Edges effect (in-place)
            // ============================================================

            struct BurntEdgesParams {
                int width, height;
                float strength;
                int blendMode; // 0=multiply, 1=colorBurn, 2=linearBurn
                int originX, originY;   // region (0,0,W,H for the full pass)
                int regionW, regionH;
            };

            kernel void burntEdgesApply(
                texture2d<float, access::read_write> stroke [[texture(0)]],
                texture2d<float, access::read> blurred [[texture(1)]],
                constant BurntEdgesParams& params [[buffer(0)]],
                uint2 gid [[thread_position_in_grid]]
            ) {
                if (gid.x >= uint(params.regionW) || gid.y >= uint(params.regionH)) return;
                gid = uint2(gid.x + uint(params.originX), gid.y + uint(params.originY));
                if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;
                float4 c = stroke.read(gid);
                if (c.a < 0.05) return;

                // Overlap + perimeter detection via blurred alpha comparison.
                // A modest blur smooths neighborhood alpha; where the original
                // alpha exceeds the blur, we're on the "interior" side of an
                // alpha falloff — the pigment-concentration zone.
                //   - Stroke perimeter: c.a high, blur.a lower (averages in
                //     transparent outside). c.a - blur.a > 0.
                //   - Overlap seam: two dabs meet, local alpha bumps. Same.
                //   - Far interior: c.a ≈ blur.a → no effect.
                float4 blur = blurred.read(gid);
                float drop = c.a - blur.a;
                float edgeFactor = clamp(drop * 4.0, 0.0, 1.0);
                if (edgeFactor < 0.02) return;

                float darkenAmount = clamp(edgeFactor * params.strength * 1.3, 0.0, 1.0);

                // Unpremultiply for color-space operations
                float3 color = c.rgb / max(c.a, 1e-4);

                // Selectable darkening operator. Multiply's main failure mode
                // is pure-primary colors (1,0,0 × 1,0,0 = 1,0,0 — no darkening),
                // so on top of any operator we always add a Bousseau color
                // darkening + linear dim so primaries still show the effect.
                float3 darkened;
                if (params.blendMode == 1) {
                    // Color Burn
                    darkened = 1.0 - min(float3(1.0), (1.0 - color) / max(color, float3(0.01)));
                } else if (params.blendMode == 2) {
                    // Linear Burn
                    darkened = max(float3(0), color + color - 1.0);
                } else {
                    // Multiply
                    darkened = color * color;
                }
                float3 mixed = mix(color, darkened, darkenAmount);

                // Bousseau NPAR 2006 color darkening — peaks at mid-tones,
                // vanishes at pure black/white. Plus a small linear dim so
                // pure-primary brushes (where multiply would be a no-op) still
                // get a visible rim.
                float d = darkenAmount * 0.55;
                float dim = darkenAmount * 0.25;
                float3 result = mixed * (1.0 - (1.0 - mixed) * d) * (1.0 - dim);

                // Repremultiply
                stroke.write(float4(result * c.a, c.a), gid);
            }

        )";

        // The split ops' kernels (#190), after the prelude above.
        for (const char* kernel : { kGradientKernelMSL, kExpandAlphaMaskKernelMSL, kApplyScatterKernelMSL,
                                    kHistogramKernelsMSL, kLabelKernelsMSL, kKeyRegionsKernelsMSL,
                                    kBlurResampleKernelsMSL }) {
            unifiedSource = [unifiedSource stringByAppendingString:@(kernel)];
        }

        NSError* error = nil;
        id<MTLLibrary> library = [device newLibraryWithSource:unifiedSource options:nil error:&error];
        if (!library) {
            NSLog(@"Failed to compile unified compute shader library: %@", error);
            return;
        }

        _computeLibrary = (__bridge_retained void*)library;

        // Extract each kernel and create pipeline states
        struct PipelineInfo {
            NSString* kernelName;
            void** pipelinePtr;
        };

        PipelineInfo pipelines[] = {
            { @"generateNoise",     &_noiseComputePipeline },
            { @"generateGradient",  &_gradientComputePipeline },
            { @"blendTextures",     &_blendComputePipeline },
            { @"blendTexturesMasked", &_blendMaskedComputePipeline },
            { @"blendTexturesRegion", &_blendRegionComputePipeline },
            { @"blendTexturesMaskedRegion", &_blendMaskedRegionComputePipeline },
            { @"compositeLayers",     &_compositeLayersComputePipeline },
            { @"blitTexture",         &_blitTextureComputePipeline },
            { @"blitTextureMasked",   &_blitTextureMaskedComputePipeline },
            { @"blitTextureAffine",   &_blitTextureAffineComputePipeline },
            { @"gaussianBlur",      &_blurComputePipeline },
            { @"unsharpMask",       &_sharpenComputePipeline },
            { @"colorAdjust",       &_colorAdjustComputePipeline },
            { @"transformTexture",  &_transformComputePipeline },
            { @"applyLevels",       &_levelsComputePipeline },
            { @"applyMask",         &_maskComputePipeline },
            { @"applyComposite",    &_compositeComputePipeline },
            { @"generateSDFShape",  &_sdfShapeComputePipeline },
            { @"createBlank",       &_blankComputePipeline },
            { @"brushStamp",        &_brushStampComputePipeline },
            { @"clearTexture",      &_clearTextureComputePipeline },
            { @"brushStampTextured", &_brushStampTexturedComputePipeline },
            { @"storeRoundingProbe", &_storeRoundingProbeComputePipeline },
            { @"brushSmudge",        &_brushSmudgeComputePipeline },
            { @"brushStampWet",      &_brushStampWetComputePipeline },
            { @"brushClone",         &_brushCloneComputePipeline },
            { @"brushHeal",          &_brushHealComputePipeline },
            { @"poissonHealStep",    &_poissonHealStepComputePipeline },
            { @"rotateTexture90", &_rotateTexture90ComputePipeline },
            { @"resizeTexture", &_resizeTextureComputePipeline },
            { @"computeKeyStats", &_keyStatsComputePipeline },
            { @"computeHistogram256", &_histogramComputePipeline },
            { @"histogramRangeBins", &_histogramRangeBinsComputePipeline },
            { @"histogramRangeStats", &_histogramRangeStatsComputePipeline },
            { @"histogramMatchTable", &_histogramMatchTableComputePipeline },
            { @"labelInit", &_labelInitComputePipeline },
            { @"labelUnite", &_labelUniteComputePipeline },
            { @"labelWrite", &_labelWriteComputePipeline },
            { @"keyRegionsClear", &_keyRegionsClearComputePipeline },
            { @"keyRegionsInsert", &_keyRegionsInsertComputePipeline },
            { @"keyRegionsValue", &_keyRegionsValueComputePipeline },
            { @"keyRegionsWrite", &_keyRegionsWriteComputePipeline },
            { @"separableGaussianBlur", &_separableBlurComputePipeline },
            { @"blurDownsample", &_blurDownsampleComputePipeline },
            { @"blurUpsample", &_blurUpsampleComputePipeline },
            { @"blurTiled", &_blurTiledComputePipeline },
            { @"blurTiledInPlace", &_blurTiledInPlaceComputePipeline },
            { @"applyInvert",    &_invertComputePipeline },
            { @"expandAlphaMask", &_expandAlphaMaskComputePipeline },
            { @"applyThreshold", &_thresholdComputePipeline },
            { @"applyCrop",      &_cropComputePipeline },
            { @"cropExtendTexture", &_cropExtendComputePipeline },
            { @"applyChannelSplit",  &_channelSplitComputePipeline },
            { @"applyChannelMerge",  &_channelMergeComputePipeline },
            { @"applyTile",          &_tileComputePipeline },
            { @"applyGradientMap",   &_gradientMapComputePipeline },
            { @"applyFloodFillRandomGrayscale", &_floodFillRandomGrayscaleComputePipeline },
            { @"applyScatter",                  &_scatterComputePipeline },
            { @"scatterResolveAngle",           &_scatterAngleComputePipeline },
            { @"scatterBounds",                 &_scatterBoundsComputePipeline },
            { @"scatterPlace",                  &_scatterPlaceComputePipeline },
            { @"applyParticles",                &_particlesComputePipeline },
            { @"applyHSLAdjust",     &_hslAdjustComputePipeline },
            { @"applyWarp",          &_warpComputePipeline },
            { @"generateCheckerboard", &_checkerboardComputePipeline },
            { @"wetEdgesApply",    &_wetEdgesComputePipeline },
            { @"burntEdgesApply",  &_burntEdgesComputePipeline },
        };

        for (const auto& info : pipelines) {
            id<MTLFunction> function = [library newFunctionWithName:info.kernelName];
            if (!function) {
                NSLog(@"Failed to find kernel: %@", info.kernelName);
                continue;
            }

            id<MTLComputePipelineState> pipeline = _kernels->Make(device, function, &error);
            if (!pipeline) {
                NSLog(@"Failed to create compute pipeline for %@: %@", info.kernelName, error);
                continue;
            }

            *(info.pipelinePtr) = (__bridge_retained void*)pipeline;
        }

        // Warm up GPU driver caches by dispatching a 1x1 no-op for each pipeline.
        // Creating pipeline state objects alone isn't enough — the GPU driver does
        // additional setup on the first dispatch of each pipeline.
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (commandQueue) {
            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                width:1 height:1 mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
            id<MTLTexture> dummy = [device newTextureWithDescriptor:desc];

            if (dummy) {
                // Create a sampler for the transformTexture kernel (access::sample)
                MTLSamplerDescriptor* samplerDesc = [[MTLSamplerDescriptor alloc] init];
                samplerDesc.minFilter = MTLSamplerMinMagFilterLinear;
                samplerDesc.magFilter = MTLSamplerMinMagFilterLinear;
                id<MTLSamplerState> sampler = [device newSamplerStateWithDescriptor:samplerDesc];

                id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
                MetalComputePass pass(cmdBuffer, *_kernels);
                id<MTLComputeCommandEncoder> encoder = pass.encoder;
                MTLSize oneThread = MTLSizeMake(1, 1, 1);

                for (const auto& info : pipelines) {
                    if (!*(info.pipelinePtr)) continue;
                    id<MTLComputePipelineState> ps = (__bridge id<MTLComputePipelineState>)*(info.pipelinePtr);
                    pass.Pipeline(ps);
                    // Bind dummy at slots 0..16 to satisfy any kernel that
                    // declares an array<texture2d, 16> binding (compositeLayers).
                    // Other kernels only read 0..2; the extra slots are harmless.
                    for (NSUInteger s = 0; s < 17; ++s) {
                        [encoder setTexture:dummy atIndex:s];
                    }
                    [encoder setSamplerState:sampler atIndex:0];
                    // Zeroed params: most kernels exit at their bounds check.
                    pass.ZeroArguments(device);
                    pass.Dispatch(oneThread, oneThread);
                }

                [encoder endEncoding];
                [cmdBuffer commit];
                [cmdBuffer waitUntilCompleted];
            }
        }

        NSLog(@"[Magerie] All %zu compute shaders compiled and warmed up from unified library",
              sizeof(pipelines) / sizeof(pipelines[0]));
    }
    ProbeStoreRounding();
    for (bool textured : {false, true}) {
        FusedStampPipeline(textured, FusedRoundMode((int)MTLPixelFormatRGBA16Float));
        FusedStampPipeline(textured, FusedRoundMode((int)MTLPixelFormatRGBA32Float));
    }
}

// Float-store rounding probe (#767)
// Measures how this GPU's float texture stores round, so the fused dab stamp
// can round between dabs in registers exactly as the store would. The probe
// values, the classifier and the log line are platform-free and shared with
// the D3D11 renderer (renderer/StoreRoundingProbe.h); this is the dispatch and
// the readback.
void MetalRenderer::ProbeStoreRounding() {
    StoreRoundingProbe probe;
    probe.half = StoreRoundingProbe::Half::Failed;
    _storeProbeDevice = _device;
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
    id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
    if (device) probe.device = [[device name] UTF8String] ?: "";

    auto finish = [&]() {
        _storeProbe = std::move(probe);
        const int m16 = FusedRoundMode((int)MTLPixelFormatRGBA16Float);
        const int m32 = FusedRoundMode((int)MTLPixelFormatRGBA32Float);
        NSLog(@"[Magerie] %s", storeprobe::Describe(_storeProbe, m16 != 0, m32 != 0).c_str());
    };
    if (!device || !queue || !_storeRoundingProbeComputePipeline) {
        probe.detail = "no device, queue or probe pipeline";
        return finish();
    }

    const std::vector<float> inputs = storeprobe::Inputs();
    const NSUInteger pixels = inputs.size() / 4;
    MTLTextureDescriptor* d16 = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA16Float
                                                                                    width:pixels height:1 mipmapped:NO];
    d16.usage = MTLTextureUsageShaderWrite;
    d16.storageMode = MTLStorageModePrivate;
    MTLTextureDescriptor* d32 = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA32Float
                                                                                    width:pixels height:1 mipmapped:NO];
    d32.usage = MTLTextureUsageShaderWrite;
    d32.storageMode = MTLStorageModePrivate;
    id<MTLTexture> t16 = [device newTextureWithDescriptor:d16];
    id<MTLTexture> t32 = [device newTextureWithDescriptor:d32];
    const NSUInteger floats = inputs.size();
    id<MTLBuffer> in = [device newBufferWithBytes:inputs.data() length:floats * 4 options:MTLResourceStorageModeShared];
    id<MTLBuffer> tz = [device newBufferWithLength:floats * 4 options:MTLResourceStorageModeShared];
    id<MTLBuffer> ne = [device newBufferWithLength:floats * 4 options:MTLResourceStorageModeShared];
    id<MTLBuffer> r16 = [device newBufferWithLength:pixels * 8 options:MTLResourceStorageModeShared];
    id<MTLBuffer> r32 = [device newBufferWithLength:pixels * 16 options:MTLResourceStorageModeShared];
    if (!t16 || !t32 || !in || !tz || !ne || !r16 || !r32) {
        probe.detail = "could not allocate probe resources";
        return finish();
    }

    id<MTLCommandBuffer> cb = [queue commandBuffer];
    MetalComputePass pass(cb, *_kernels);
    id<MTLComputeCommandEncoder> enc = pass.encoder;
    pass.Pipeline((__bridge id<MTLComputePipelineState>)_storeRoundingProbeComputePipeline);
    [enc setTexture:t16 atIndex:0];
    [enc setTexture:t32 atIndex:1];
    const uint32_t count = (uint32_t)pixels;
    pass.Bytes(&count, sizeof(count), 0);
    pass.Buffer(in, 0, 1);
    pass.Buffer(tz, 0, 2);
    pass.Buffer(ne, 0, 3);
    pass.Dispatch(MTLSizeMake(1, 1, 1), MTLSizeMake(pixels, 1, 1));
    [enc endEncoding];
    id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
    [blit copyFromTexture:t16 sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0)
               sourceSize:MTLSizeMake(pixels, 1, 1) toBuffer:r16 destinationOffset:0
   destinationBytesPerRow:pixels * 8 destinationBytesPerImage:pixels * 8];
    [blit copyFromTexture:t32 sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0)
               sourceSize:MTLSizeMake(pixels, 1, 1) toBuffer:r32 destinationOffset:0
   destinationBytesPerRow:pixels * 16 destinationBytesPerImage:pixels * 16];
    [blit endEncoding];
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [cb addCompletedHandler:^(id<MTLCommandBuffer>) { dispatch_semaphore_signal(done); }];
    [cb commit];
    if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC)) != 0) {
        probe.detail = "timed out";
        return finish();
    }
    if (cb.status != MTLCommandBufferStatusCompleted) {
        probe.detail = std::string("command buffer failed: ") + (cb.error ? [[cb.error localizedDescription] UTF8String] : "unknown");
        return finish();
    }

    const uint16_t* h16 = static_cast<const uint16_t*>([r16 contents]);
    const float* f32 = static_cast<const float*>([r32 contents]);
    const float* ftz = static_cast<const float*>([tz contents]);
    const float* fne = static_cast<const float*>([ne contents]);
    storeprobe::Classify(probe, inputs, h16, ftz, fne, f32);
    finish();
}

void* MetalRenderer::FusedStampPipeline(bool textured, int roundMode) {
    if (roundMode < 0 || roundMode > 3) return nullptr;
    void*& slot = _fusedStampPipelines[textured ? 1 : 0][roundMode];
    if (slot) return slot;
    id<MTLLibrary> library = (__bridge id<MTLLibrary>)_computeLibrary;
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
    if (!library || !device) return nullptr;
    NSString* name = textured ? @"brushStampTexturedBatchFused" : @"brushStampBatchFused";
    MTLFunctionConstantValues* constants = [MTLFunctionConstantValues new];
    const int mode = roundMode;
    [constants setConstantValue:&mode type:MTLDataTypeInt atIndex:0];
    NSError* error = nil;
    id<MTLFunction> fn = [library newFunctionWithName:name constantValues:constants error:&error];
    id<MTLComputePipelineState> ps = _kernels->Make(device, fn, &error);
    if (!ps) {
        NSLog(@"[Magerie] Failed to build %@ (round mode %d): %@", name, roundMode, error);
        return nullptr;
    }
    // Warm it like the table's pipelines: zeroed params exit at the bounds check.
    id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
    MTLTextureDescriptor* d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA16Float
                                                                                  width:1 height:1 mipmapped:NO];
    d.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
    d.storageMode = MTLStorageModePrivate;
    id<MTLTexture> dummy = [device newTextureWithDescriptor:d];
    if (queue && dummy) {
        id<MTLCommandBuffer> cb = [queue commandBuffer];
        MetalComputePass pass(cb, *_kernels);
        id<MTLComputeCommandEncoder> enc = pass.encoder;
        pass.Pipeline(ps);
        for (NSUInteger i = 0; i < 4; ++i) [enc setTexture:dummy atIndex:i];
        pass.ZeroArguments(device);
        pass.Dispatch(MTLSizeMake(1, 1, 1), MTLSizeMake(1, 1, 1));
        [enc endEncoding];
        [cb commit];
    }
    slot = (__bridge_retained void*)ps;
    return slot;
}

int MetalRenderer::FusedRoundMode(int pixelFormat) {
    if (_forceFusedRoundFence) return 0;
    if (_storeProbeDevice != _device) ProbeStoreRounding();
    if (pixelFormat == (int)MTLPixelFormatRGBA16Float) {
        switch (_storeProbe.half) {
            case StoreRoundingProbe::Half::TowardZero: return 1;
            case StoreRoundingProbe::Half::NearestEven: return 2;
            default: return 0;   // unprobed, failed or other: the fence
        }
    }
    if (pixelFormat == (int)MTLPixelFormatRGBA32Float) return _storeProbe.float32Exact ? 3 : 0;
    return 0;
}

MetalRenderer::~MetalRenderer() {
    for (auto& tracked : _sampleCountedPipelines) CFRelease(tracked.first);
    _sampleCountedPipelines.clear();
    // Wait for all in-flight frames to complete before releasing resources
    if (_frameSemaphore) {
        dispatch_semaphore_t sem = (__bridge dispatch_semaphore_t)_frameSemaphore;
        for (int i = 0; i < 3; i++) {
            dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
        }
        for (int i = 0; i < 3; i++) {
            dispatch_semaphore_signal(sem);
        }
        CFRelease(_frameSemaphore);
        _frameSemaphore = nullptr;
    }
    if (_commandQueue) {
        CFRelease(_commandQueue);
    }
    ReleaseOffscreenTarget();
    DropFrameCapture();
    DropFrameRead();
    if (_heldDrawablesForTests) CFRelease(_heldDrawablesForTests);
    _heldDrawablesForTests = nullptr;
    if (_drawableTexturesForTests) CFRelease(_drawableTexturesForTests);
    _drawableTexturesForTests = nullptr;
    if (_captureTextureCache) CFRelease(_captureTextureCache);
    _captureTextureCache = nullptr;
    if (_pipelineState) {
        CFRelease(_pipelineState);
    }
    if (_texturedReplacePipelineState) {
        CFRelease(_texturedReplacePipelineState);
        _texturedReplacePipelineState = nullptr;
    }
    if (_texturedPipelineState) {
        CFRelease(_texturedPipelineState);
    }
    if (_linearSamplerState) {
        CFRelease(_linearSamplerState);
    }
    if (_nearestSamplerState) {
        CFRelease(_nearestSamplerState);
    }
    if (_sdfPipelineState) {
        CFRelease(_sdfPipelineState);
    }
    if (_gradientPipelineState) {
        CFRelease(_gradientPipelineState);
    }
    if (_msaaTexture && _actualSampleCount > 1) {
        CFRelease(_msaaTexture);
    }
    if (_stencilTexture) {
        CFRelease(_stencilTexture);
    }
    if (_stencilPipelineState) {
        CFRelease(_stencilPipelineState);
    }
    if (_depthStencilStateWrite) {
        CFRelease(_depthStencilStateWrite);
    }
    if (_depthStencilStateTest) {
        CFRelease(_depthStencilStateTest);
    }
    if (_depthStencilStateNone) {
        CFRelease(_depthStencilStateNone);
    }
    // Clean up compute pipelines
    if (_noiseComputePipeline) {
        CFRelease(_noiseComputePipeline);
    }
    if (_gradientComputePipeline) {
        CFRelease(_gradientComputePipeline);
    }
    if (_blendComputePipeline) {
        CFRelease(_blendComputePipeline);
    }
    if (_blendMaskedRegionComputePipeline) {
        CFRelease(_blendMaskedRegionComputePipeline);
    }
    if (_blendRegionComputePipeline) {
        CFRelease(_blendRegionComputePipeline);
    }
    if (_compositeLayersComputePipeline) {
        CFRelease(_compositeLayersComputePipeline);
    }
    if (_blitTextureComputePipeline) {
        CFRelease(_blitTextureComputePipeline);
    }
    if (_blitTextureMaskedComputePipeline) {
        CFRelease(_blitTextureMaskedComputePipeline);
    }
    if (_blitTextureAffineComputePipeline) {
        CFRelease(_blitTextureAffineComputePipeline);
    }
    if (_blurComputePipeline) {
        CFRelease(_blurComputePipeline);
    }
    if (_sharpenComputePipeline) {
        CFRelease(_sharpenComputePipeline);
    }
    if (_colorAdjustComputePipeline) {
        CFRelease(_colorAdjustComputePipeline);
    }
    if (_transformComputePipeline) {
        CFRelease(_transformComputePipeline);
    }
    if (_levelsComputePipeline) {
        CFRelease(_levelsComputePipeline);
    }
    if (_maskComputePipeline) {
        CFRelease(_maskComputePipeline);
    }
    if (_compositeComputePipeline) {
        CFRelease(_compositeComputePipeline);
    }
    if (_sdfShapeComputePipeline) {
        CFRelease(_sdfShapeComputePipeline);
    }
    if (_blankComputePipeline) {
        CFRelease(_blankComputePipeline);
    }
    if (_brushStampComputePipeline) {
        CFRelease(_brushStampComputePipeline);
    }
    for (auto& byMode : _fusedStampPipelines) {
        for (void*& ps : byMode) {
            if (ps) CFRelease(ps);
            ps = nullptr;
        }
    }
    if (_storeRoundingProbeComputePipeline) {
        CFRelease(_storeRoundingProbeComputePipeline);
        _storeRoundingProbeComputePipeline = nullptr;
    }
    if (_clearTextureComputePipeline) {
        CFRelease(_clearTextureComputePipeline);
    }
    if (_channelSplitComputePipeline) {
        CFRelease(_channelSplitComputePipeline);
    }
    if (_channelMergeComputePipeline) {
        CFRelease(_channelMergeComputePipeline);
    }
    if (_tileComputePipeline) {
        CFRelease(_tileComputePipeline);
    }
    if (_gradientMapComputePipeline) {
        CFRelease(_gradientMapComputePipeline);
    }
    if (_floodFillRandomGrayscaleComputePipeline) {
        CFRelease(_floodFillRandomGrayscaleComputePipeline);
    }
    for (void* scatter : { _scatterComputePipeline, _scatterAngleComputePipeline, _scatterBoundsComputePipeline, _scatterPlaceComputePipeline }) {
        if (scatter) CFRelease(scatter);
    }
    if (_particlesComputePipeline) {
        CFRelease(_particlesComputePipeline);
    }
    if (_hslAdjustComputePipeline) {
        CFRelease(_hslAdjustComputePipeline);
    }
    if (_warpComputePipeline) {
        CFRelease(_warpComputePipeline);
    }
    if (_checkerboardComputePipeline) {
        CFRelease(_checkerboardComputePipeline);
    }
    if (_wetEdgesComputePipeline) {
        CFRelease(_wetEdgesComputePipeline);
    }
    if (_burntEdgesComputePipeline) {
        CFRelease(_burntEdgesComputePipeline);
    }
    if (_computeLibrary) {
        CFRelease(_computeLibrary);
    }
    if (_blendMaskedComputePipeline) {
        CFRelease(_blendMaskedComputePipeline);
    }
    if (_brushStampTexturedComputePipeline) {
        CFRelease(_brushStampTexturedComputePipeline);
    }
    if (_brushSmudgeComputePipeline) {
        CFRelease(_brushSmudgeComputePipeline);
    }
    if (_smudgeSourceTex) {
        CFRelease(_smudgeSourceTex);
        _smudgeSourceTex = nullptr;
    }
    if (_brushStampWetComputePipeline) {
        CFRelease(_brushStampWetComputePipeline);
    }
    if (_brushCloneComputePipeline) {
        CFRelease(_brushCloneComputePipeline);
    }
    if (_brushHealComputePipeline) {
        CFRelease(_brushHealComputePipeline);
    }
    if (_poissonHealStepComputePipeline) {
        CFRelease(_poissonHealStepComputePipeline);
    }
    if (_rotateTexture90ComputePipeline) {
        CFRelease(_rotateTexture90ComputePipeline);
    }
    if (_resizeTextureComputePipeline) {
        CFRelease(_resizeTextureComputePipeline);
    }
    if (_separableBlurComputePipeline) {
        CFRelease(_separableBlurComputePipeline);
    }
    if (_blurDownsampleComputePipeline) CFRelease(_blurDownsampleComputePipeline);
    if (_blurUpsampleComputePipeline) CFRelease(_blurUpsampleComputePipeline);
    if (_blurTiledComputePipeline) CFRelease(_blurTiledComputePipeline);
    if (_blurTiledInPlaceComputePipeline) CFRelease(_blurTiledInPlaceComputePipeline);
    if (_invertComputePipeline) {
        CFRelease(_invertComputePipeline);
    }
    if (_expandAlphaMaskComputePipeline) {
        CFRelease(_expandAlphaMaskComputePipeline);
    }
    if (_thresholdComputePipeline) {
        CFRelease(_thresholdComputePipeline);
    }
    if (_cropComputePipeline) {
        CFRelease(_cropComputePipeline);
    }
    if (_cropExtendComputePipeline) {
        CFRelease(_cropExtendComputePipeline);
    }
    // Release user-compiled shader pipelines
    for (auto& [hash, pipeline] : _customShaderPipelines) {
        if (pipeline) CFRelease(pipeline);
    }
    _customShaderPipelines.clear();
    // Release custom-shader dispatch caches (#503 P0-D)
    for (auto& [key, tex] : _blankShaderInputs) {
        if (tex) CFRelease(tex);
    }
    _blankShaderInputs.clear();
    if (_shaderFallbackTex) { CFRelease(_shaderFallbackTex); _shaderFallbackTex = nullptr; }
    if (_shaderSampler) { CFRelease(_shaderSampler); _shaderSampler = nullptr; }
    if (_shaderRepeatSampler) { CFRelease(_shaderRepeatSampler); _shaderRepeatSampler = nullptr; }
    // Release compositing pool textures
    for (auto& entry : _compositingPool) {
        if (entry.msaaTexture) CFRelease(entry.msaaTexture);
        if (entry.resolveTexture) CFRelease(entry.resolveTexture);
        if (entry.stencilTexture) CFRelease(entry.stencilTexture);
    }
    _compositingPool.clear();
    PurgeRetainedLayers(true);
    // Release frozen backdrop blur cache
    for (auto& [key, fb] : _frozenBackdropCache) {
        if (fb.texture) CFRelease(fb.texture);
    }
    _frozenBackdropCache.clear();
}

// Helper: clear color for offscreen compositing layers (transparent) vs main target (app bg)
static MTLClearColor GetCompositingClearColor(bool inCompositingLayer) {
    return inCompositingLayer
        ? MTLClearColorMake(0, 0, 0, 0)
        : MTLClearColorMake(0.1, 0.1, 0.18, 1.0);
}

bool MetalRenderer::BeginFrame() {
    PushFramePool();  // MetalRenderer+FramePool.mm
    // Wait for a frame slot to become available (triple-buffering)
    if (_frameSemaphore) {
        dispatch_semaphore_wait((__bridge dispatch_semaphore_t)_frameSemaphore, DISPATCH_TIME_FOREVER);
    }

    _vertices.clear();
    _indices.clear();
    _sdfVertices.clear();
    _sdfIndices.clear();
    _gradientVertices.clear();
    _gradientIndices.clear();
    _texturedVertices.clear();
    _texturedIndices.clear();
    _currentBatchTexture = nullptr;
    _currentBatchLuminanceAsAlpha = false;
    _bufferPool->BeginFrame();
    _retainFrame++;
    PurgeRetainedLayers(false);
    TrimMeshTargets();   // MetalRenderer+Mesh.mm (#1279)
    _frameCleared = false;
    _debugDrawCalls.clear();
    _debugDrawOrder = 0;
    _currentOpacity = 1.0f;
    _currentTransform = Mat3::Identity();
    _currentTransformOrigin = Point(0, 0);
    _hasNonIdentityTransform = false;
    _opacityStack.clear();
    _transformStack.clear();
    _transformOriginStack.clear();
    _roundedClipStack.clear();
    _compositingStack.clear();
    _stencilRefValue = 0;

    // Reset render stats for this frame
    _currentStats = RenderStats();
    _currentStats.layoutTimeUs = static_cast<float>(_lastLayoutTimeUs);
    _currentStats.renderTimeUs = static_cast<float>(_lastRenderTimeUs);
    _currentStats.fps = _currentFPS;

    if (_metalLayer) {
        CAMetalLayer* layer = (__bridge CAMetalLayer*)_metalLayer;
        // Readback copies the drawable, which framebuffer-only forbids; only a
        // process that reads back pays for a readable one.
        if ((_needsReadback || _frameReadDone) && layer.framebufferOnly) layer.framebufferOnly = NO;
        _currentDrawable = (__bridge_retained void*)[layer nextDrawable];
        if (_currentDrawable) _frameTarget = (__bridge void*)((__bridge id<CAMetalDrawable>)_currentDrawable).texture;
        if (_frameTarget && _drawableTexturesForTests) [(__bridge NSHashTable*)_drawableTexturesForTests addObject:(__bridge id)_frameTarget];
    } else {
        _frameTarget = AcquireOffscreenTarget();
    }

    if (!_frameTarget) {
        // Signal semaphore back to avoid deadlock — we waited but won't produce a frame
        if (_frameSemaphore) {
            dispatch_semaphore_signal((__bridge dispatch_semaphore_t)_frameSemaphore);
        }
        // No drawable this tick. Returning false makes SceneRenderer skip the
        // draw walk + EndFrame; the semaphore was already balanced above.
        PopFramePool();
        return false;
    }

    // Create/update MSAA texture and stencil texture if needed
    id<MTLTexture> target = (__bridge id<MTLTexture>)_frameTarget;
    int texWidth = static_cast<int>(target.width);
    int texHeight = static_cast<int>(target.height);
    if (_actualSampleCount > 1) {
        UpdateMSAATexture(texWidth, texHeight);
    } else {
        // Exact rendering (SetExactRendering): draw straight into the
        // frame target, a render target even when framebuffer-only. Not
        // retained: the drawable (or the renderer) holds it for the frame, and
        // EndFrame lets go.
        _msaaTexture = _frameTarget;
    }
    UpdateStencilTexture(texWidth, texHeight);
    _currentResolveTexture = (_actualSampleCount > 1) ? _frameTarget : nullptr;
    _framePasses.Roll();
    _clearTransparent = false;

    id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
    _commandBuffer = (__bridge_retained void*)[queue commandBuffer];
    return true;
}

void MetalRenderer::EndFrame() {
    struct PopAtExit { MetalRenderer& r; ~PopAtExit() { r.PopFramePool(); } } popAtExit{*this};
    if (!_frameTarget || !_commandBuffer) {
        // Signal semaphore to avoid deadlock — BeginFrame already waited
        if (_frameSemaphore) {
            dispatch_semaphore_signal((__bridge dispatch_semaphore_t)_frameSemaphore);
        }
        return;
    }

    FlushBatch();
    FlushSDFBatch();
    FlushGradientBatch();
    FlushTexturedBatch();

    // Finalize render stats from debug draw calls
    _currentStats.primitiveCount = _debugDrawOrder;
    _lastStats = _currentStats;

    // Render debug overlay if enabled (FPS display or element debug)
    if (_debugMode != DebugMode::None) {
        RenderDebugOverlay();
    }

    id<MTLCommandBuffer> commandBuffer = (__bridge id<MTLCommandBuffer>)_commandBuffer;
    id<MTLTexture> target = (__bridge id<MTLTexture>)_frameTarget;

    // Resolve MSAA texture to the frame target (if the frame wasn't cleared,
    // nothing was rendered: it resolves the clear colour)
    if (_msaaTexture) {
        EncodeResolve((__bridge void*)commandBuffer, _msaaTexture, _frameTarget, !_frameCleared);
    }
    EndRenderEncoder();
    _currentResolveTexture = nullptr;

    // Conditionally blit to readback texture — only when explicitly requested
    // (forceRender sets _needsReadback before rendering for readPixel/captureScreenshot)
    bool doReadback = _needsReadback;
    if (doReadback) {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        NSUInteger texWidth = target.width;
        NSUInteger texHeight = target.height;

        // Create or recreate readback texture if size changed
        id<MTLTexture> existingReadback = (__bridge id<MTLTexture>)_readbackTexture;
        if (!existingReadback || existingReadback.width != texWidth || existingReadback.height != texHeight) {
            if (_readbackTexture) {
                CFRelease(_readbackTexture);
            }
            MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                            width:texWidth
                                                                                           height:texHeight
                                                                                        mipmapped:NO];
            desc.storageMode = MTLStorageModeShared;  // CPU-readable
            desc.usage = MTLTextureUsageShaderRead;
            id<MTLTexture> newReadback = [device newTextureWithDescriptor:desc];
            _readbackTexture = (__bridge_retained void*)newReadback;
        }

        // Copy the frame target to the readback texture
        id<MTLTexture> readbackTex = (__bridge id<MTLTexture>)_readbackTexture;
        id<MTLBlitCommandEncoder> blitEncoder = [commandBuffer blitCommandEncoder];
        [blitEncoder copyFromTexture:target
                         sourceSlice:0
                         sourceLevel:0
                        sourceOrigin:MTLOriginMake(0, 0, 0)
                          sourceSize:MTLSizeMake(texWidth, texHeight, 1)
                           toTexture:readbackTex
                    destinationSlice:0
                    destinationLevel:0
                   destinationOrigin:MTLOriginMake(0, 0, 0)];
        [blitEncoder endEncoding];
    }
    // A headless export's frame, straight to its encoder's buffer.
    if (_captureBuffer) EncodeFrameCapture((__bridge void*)commandBuffer, (__bridge void*)target);
    if (_frameReadDone) EncodeFrameRead((__bridge void*)commandBuffer, (__bridge void*)target);

    if (_currentDrawable) [commandBuffer presentDrawable:(__bridge id<CAMetalDrawable>)_currentDrawable];
    penlat::OnCommit((__bridge void*)commandBuffer, _currentDrawable);   // MAGERIE_PEN_LATENCY
    if (_actualSampleCount == 1) _msaaTexture = nullptr;  // the frame target, borrowed for this frame
    _frameTarget = nullptr;

    if (doReadback) {
        // Synchronous path: need valid readback data immediately
        [commandBuffer commit];
        [commandBuffer waitUntilCompleted];
        _needsReadback = false;

        // Purge idle compositing textures
        PurgeCompositingPool();

        CFRelease(_commandBuffer);
        if (_currentDrawable) CFRelease(_currentDrawable);
        _commandBuffer = nullptr;
        _currentDrawable = nullptr;

        // Signal semaphore synchronously
        if (_frameSemaphore) {
            dispatch_semaphore_signal((__bridge dispatch_semaphore_t)_frameSemaphore);
        }
    } else {
        // Async path: signal semaphore when GPU completes (no blocking)
        // Prevent premature release by moving the retained refs into the block
        void* capturedCommandBuffer = _commandBuffer;
        void* capturedDrawable = _currentDrawable;
        void* capturedSemaphore = _frameSemaphore;
        _commandBuffer = nullptr;
        _currentDrawable = nullptr;

        [commandBuffer addCompletedHandler:^(id<MTLCommandBuffer> _Nonnull) {
            CFRelease(capturedCommandBuffer);
            if (capturedDrawable) CFRelease(capturedDrawable);
            if (capturedSemaphore) {
                dispatch_semaphore_signal((__bridge dispatch_semaphore_t)capturedSemaphore);
            }
        }];
        [commandBuffer commit];

        // Purge idle compositing textures
        PurgeCompositingPool();
    }
}

void MetalRenderer::FlushBatch() {
    if (_vertices.empty() || !_frameTarget || !_commandBuffer || !_msaaTexture) return;

    // Track render stats
    _currentStats.drawCalls++;
    _currentStats.drawCallsRegular++;
    _currentStats.verticesRegular += static_cast<int>(_vertices.size());
    _currentStats.totalVertices += static_cast<int>(_vertices.size());
    _currentStats.totalIndices += static_cast<int>(_indices.size());

    id<MTLRenderPipelineState> pipelineState = (__bridge id<MTLRenderPipelineState>)_pipelineState;

    id<MTLRenderCommandEncoder> encoder = (__bridge id<MTLRenderCommandEncoder>)AcquireRenderEncoder();
    [encoder setRenderPipelineState:pipelineState];

    // Constrain viewport to logical pixel dimensions. Compositing layer textures
    // are aligned to 64-pixel multiples for cache reuse, so the texture may be
    // larger than _width*_scale. Without an explicit viewport, Metal defaults to
    // the full texture size, stretching content and misaligning scissor rects.
    [encoder setViewport:(MTLViewport){ 0, 0,
        static_cast<double>(_width) * _scale,
        static_cast<double>(_height) * _scale, 0, 1 }];

    // Apply scissor rect if clipping is active
    if (_hasClip) {
        MTLScissorRect scissor;
        scissor.x = static_cast<NSUInteger>(std::max(0.0f, _currentClip.x * _scale));
        scissor.y = static_cast<NSUInteger>(std::max(0.0f, _currentClip.y * _scale));
        scissor.width = static_cast<NSUInteger>(std::max(1.0f, _currentClip.width * _scale));
        scissor.height = static_cast<NSUInteger>(std::max(1.0f, _currentClip.height * _scale));
        // Clamp to texture bounds
        NSUInteger texWidth = static_cast<NSUInteger>(_width * _scale);
        NSUInteger texHeight = static_cast<NSUInteger>(_height * _scale);
        scissor.x = std::min(scissor.x, texWidth > 0 ? texWidth - 1 : 0);
        scissor.y = std::min(scissor.y, texHeight > 0 ? texHeight - 1 : 0);
        scissor.width = std::min(scissor.width, texWidth - scissor.x);
        scissor.height = std::min(scissor.height, texHeight - scissor.y);
        [encoder setScissorRect:scissor];
    }

    // Create vertex buffer from pool
    size_t vertexDataSize = _vertices.size() * sizeof(Vertex);
    id<MTLBuffer> vertexBuffer = (__bridge id<MTLBuffer>)_bufferPool->Acquire(vertexDataSize);
    memcpy([vertexBuffer contents], _vertices.data(), vertexDataSize);

    size_t indexDataSize = _indices.size() * sizeof(uint32_t);
    id<MTLBuffer> indexBuffer = (__bridge id<MTLBuffer>)_bufferPool->Acquire(indexDataSize);
    memcpy([indexBuffer contents], _indices.data(), indexDataSize);

    // Set uniforms (viewport size in pixels)
    float uniforms[2] = { static_cast<float>(_width) * _scale, static_cast<float>(_height) * _scale };
    [encoder setVertexBytes:uniforms length:sizeof(uniforms) atIndex:1];

    // Bind SDF clip uniforms
    struct { uint32_t clipCount; uint32_t _pad[3]; SdfClipRect clips[8]; } clipUniforms = {};
    clipUniforms.clipCount = static_cast<uint32_t>(std::min(_sdfClipStack.size(), size_t(8)));
    for (uint32_t i = 0; i < clipUniforms.clipCount; i++) clipUniforms.clips[i] = _sdfClipStack[i];
    [encoder setFragmentBytes:&clipUniforms length:sizeof(clipUniforms) atIndex:2];

    // Draw
    [encoder setVertexBuffer:vertexBuffer offset:0 atIndex:0];
    [encoder drawIndexedPrimitives:MTLPrimitiveTypeTriangle
                        indexCount:_indices.size()
                         indexType:MTLIndexTypeUInt32
                       indexBuffer:indexBuffer
                 indexBufferOffset:0];

    _vertices.clear();
    _indices.clear();
}

// Compute batch (AGR P3.3)
//
// Per-thread active compute batch buffer. Groups consecutive GPU kernels from
// native executors into one MTLCommandBuffer + one waitUntilCompleted at the
// chain boundary (slice end), instead of one per kernel.
//
// Thread-local so the eval thread's batch is invisible to the main thread's
// concurrent paint / render work. Only the thread that called BeginComputeBatch
// contributes to or commits the batch.
//
// The eval thread owns its batch for the duration of one epoch slice. Main
// opens one only when it runs a slice itself (no eval lane: the executeSlice
// binding and tests). A slice that hands work to main commits it first (#945).
static thread_local void* tl_computeBatch = nullptr;

void* CurrentComputeBatch() { return tl_computeBatch; }

// The command buffer an op encodes into: this thread's open compute batch when
// there is one (a buffer of its own, committed while the batch is open, would
// run ahead of the batch's writes it reads, #945), else a fresh one the op
// hands to CommitWithoutWait. `batched` says which.
id<MTLCommandBuffer> OpCommandBuffer(id<MTLCommandQueue> queue, bool& batched) {
    batched = tl_computeBatch != nullptr;
    return batched ? (__bridge id<MTLCommandBuffer>)tl_computeBatch : [queue commandBuffer];
}

// Commit an op's own buffer with no waitUntilCompleted (#272), as #503 P0-A
// and P0-D did. The queue is in-order and hazard-tracked, so later GPU
// consumers see the finished write. CPU readback paths (ReadTextureData) sync
// themselves. The buffer retains the textures it uses until it completes, so
// a caller may release its input at once. A wait here blocked the calling
// thread (a JS executor's, the main thread) on all the GPU work queued ahead:
// 2.9 ms per Color Adjust on a paint-style chain, a third of each second of
// drag. A runtime GPU fault cannot fail the call (as in D3D11); it is logged.
// The queue holds at most 64 uncompleted buffers (newCommandQueue), so a long
// drag cannot queue without bound: the next commandBuffer waits for one.
void CommitWithoutWait(id<MTLCommandBuffer> buffer, const char* op) {
    [buffer addCompletedHandler:^(id<MTLCommandBuffer> cb) {
        if (cb.status == MTLCommandBufferStatusError) {
            fprintf(stderr, "[metal] %s async GPU error: %s\n", op,
                cb.error ? [[cb.error localizedDescription] UTF8String] : "unknown");
        }
    }];
    [buffer commit];
}

void MetalRenderer::BeginComputeBatch() {
    if (tl_computeBatch) return;  // already open on this thread
    @autoreleasepool {
        id<MTLCommandQueue> q = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!q) return;
        id<MTLCommandBuffer> buf = [q commandBuffer];
        if (buf) tl_computeBatch = (__bridge_retained void*)buf;
    }
}

void MetalRenderer::CommitComputeBatch() {
    if (!tl_computeBatch) return;
    @autoreleasepool {
        id<MTLCommandBuffer> buf = (__bridge_transfer id<MTLCommandBuffer>)tl_computeBatch;
        tl_computeBatch = nullptr;
        [buf commit];
        [buf waitUntilCompleted];
        if (buf.status == MTLCommandBufferStatusError) {
            NSLog(@"CommitComputeBatch: batch error: %@", buf.error);
        }
    }
}

void MetalRenderer::Resize(int width, int height) {
    _width = width;
    _height = height;
    _drawableWidth = width;
    _drawableHeight = height;
}

void MetalRenderer::AddVertex(float x, float y, const Color& color) {
    // Apply current opacity to color alpha
    float finalAlpha = color.a * _currentOpacity;
    _vertices.push_back({x * _scale, y * _scale, color.r, color.g, color.b, finalAlpha});
}

void MetalRenderer::AddTriangle(uint32_t i0, uint32_t i1, uint32_t i2) {
    _indices.push_back(i0);
    _indices.push_back(i1);
    _indices.push_back(i2);
}

void MetalRenderer::AddQuad(const Rect& rect, const Color& color) {
    // Flush other batches before adding to regular batch to preserve z-ordering.
    // When textured batch has content, flush ALL batches (including our own) so that
    // earlier regular elements are drawn before the pending text, which is drawn before us.
    if (!_texturedVertices.empty()) {
        FlushBatch();
        FlushSDFBatch();
        FlushGradientBatch();
        FlushTexturedBatch();
    } else {
        FlushSDFBatch();
        FlushGradientBatch();
    }

    // Transform the 4 corners directly (not AABB) to support rotation/scale/skew
    Point p0 = _currentTransform.Transform(Point(rect.x, rect.y));
    Point p1 = _currentTransform.Transform(Point(rect.x + rect.width, rect.y));
    Point p2 = _currentTransform.Transform(Point(rect.x + rect.width, rect.y + rect.height));
    Point p3 = _currentTransform.Transform(Point(rect.x, rect.y + rect.height));

    uint32_t base = static_cast<uint32_t>(_vertices.size());

    AddVertex(p0.x, p0.y, color);
    AddVertex(p1.x, p1.y, color);
    AddVertex(p2.x, p2.y, color);
    AddVertex(p3.x, p3.y, color);

    AddTriangle(base, base + 1, base + 2);
    AddTriangle(base, base + 2, base + 3);
}

void MetalRenderer::AddArc(float cx, float cy, float radius, float startAngle, float endAngle, const Color& color, int segments) {
    uint32_t centerIdx = static_cast<uint32_t>(_vertices.size());
    AddVertex(cx, cy, color);

    float angleStep = (endAngle - startAngle) / segments;

    for (int i = 0; i <= segments; ++i) {
        float angle = startAngle + i * angleStep;
        float x = cx + radius * std::cos(angle);
        float y = cy + radius * std::sin(angle);
        AddVertex(x, y, color);

        if (i > 0) {
            AddTriangle(centerIdx, centerIdx + i, centerIdx + i + 1);
        }
    }
}

void MetalRenderer::AddRoundedRect(const Rect& rect, float radius, const Color& color) {
    Rect r = ApplyCurrentTransform(rect);

    // Clamp radius to half of the smallest dimension
    radius = std::min(radius, std::min(r.width, r.height) / 2.0f);

    if (radius <= 0) {
        AddQuad(rect, color);
        return;
    }

    // Inner rectangles (cross pattern)
    // Horizontal bar
    Rect hBar(r.x + radius, r.y, r.width - 2 * radius, r.height);
    // Vertical bar
    Rect vBar(r.x, r.y + radius, r.width, r.height - 2 * radius);

    // Add center quad
    uint32_t base = static_cast<uint32_t>(_vertices.size());
    AddVertex(r.x + radius, r.y + radius, color);
    AddVertex(r.x + r.width - radius, r.y + radius, color);
    AddVertex(r.x + r.width - radius, r.y + r.height - radius, color);
    AddVertex(r.x + radius, r.y + r.height - radius, color);
    AddTriangle(base, base + 1, base + 2);
    AddTriangle(base, base + 2, base + 3);

    // Add edge rectangles
    // Top
    base = static_cast<uint32_t>(_vertices.size());
    AddVertex(r.x + radius, r.y, color);
    AddVertex(r.x + r.width - radius, r.y, color);
    AddVertex(r.x + r.width - radius, r.y + radius, color);
    AddVertex(r.x + radius, r.y + radius, color);
    AddTriangle(base, base + 1, base + 2);
    AddTriangle(base, base + 2, base + 3);

    // Bottom
    base = static_cast<uint32_t>(_vertices.size());
    AddVertex(r.x + radius, r.y + r.height - radius, color);
    AddVertex(r.x + r.width - radius, r.y + r.height - radius, color);
    AddVertex(r.x + r.width - radius, r.y + r.height, color);
    AddVertex(r.x + radius, r.y + r.height, color);
    AddTriangle(base, base + 1, base + 2);
    AddTriangle(base, base + 2, base + 3);

    // Left
    base = static_cast<uint32_t>(_vertices.size());
    AddVertex(r.x, r.y + radius, color);
    AddVertex(r.x + radius, r.y + radius, color);
    AddVertex(r.x + radius, r.y + r.height - radius, color);
    AddVertex(r.x, r.y + r.height - radius, color);
    AddTriangle(base, base + 1, base + 2);
    AddTriangle(base, base + 2, base + 3);

    // Right
    base = static_cast<uint32_t>(_vertices.size());
    AddVertex(r.x + r.width - radius, r.y + radius, color);
    AddVertex(r.x + r.width, r.y + radius, color);
    AddVertex(r.x + r.width, r.y + r.height - radius, color);
    AddVertex(r.x + r.width - radius, r.y + r.height - radius, color);
    AddTriangle(base, base + 1, base + 2);
    AddTriangle(base, base + 2, base + 3);

    // Add corner arcs
    const int segments = 8;
    const float pi = 3.14159265358979f;

    // Top-left
    AddArc(r.x + radius, r.y + radius, radius, pi, pi * 1.5f, color, segments);
    // Top-right
    AddArc(r.x + r.width - radius, r.y + radius, radius, pi * 1.5f, pi * 2.0f, color, segments);
    // Bottom-right
    AddArc(r.x + r.width - radius, r.y + r.height - radius, radius, 0, pi * 0.5f, color, segments);
    // Bottom-left
    AddArc(r.x + radius, r.y + r.height - radius, radius, pi * 0.5f, pi, color, segments);
}

Point MetalRenderer::ApplyCurrentTransform(const Point& p) const {
    return _currentTransform.Transform(p);
}

Rect MetalRenderer::ApplyCurrentTransform(const Rect& rect) const {
    // Transform the 4 corners using the full composed matrix and return the AABB
    Point p0 = _currentTransform.Transform(Point(rect.x, rect.y));
    Point p1 = _currentTransform.Transform(Point(rect.x + rect.width, rect.y));
    Point p2 = _currentTransform.Transform(Point(rect.x + rect.width, rect.y + rect.height));
    Point p3 = _currentTransform.Transform(Point(rect.x, rect.y + rect.height));

    // Compute axis-aligned bounding box
    float minX = std::min({p0.x, p1.x, p2.x, p3.x});
    float minY = std::min({p0.y, p1.y, p2.y, p3.y});
    float maxX = std::max({p0.x, p1.x, p2.x, p3.x});
    float maxY = std::max({p0.y, p1.y, p2.y, p3.y});

    return Rect(minX, minY, maxX - minX, maxY - minY);
}

void MetalRenderer::FillRect(const Rect& rect, const Color& color) {
    RecordDebugDraw(rect, BatchType::Regular);
    AddQuad(rect, color);
}

void MetalRenderer::FillRoundedRect(const Rect& rect, float radius, const Color& color) {
    FillRoundedRect(rect, CornerRadii(radius), color);
}

void MetalRenderer::FillRoundedRect(const Rect& rect, const CornerRadii& radii, const Color& color) {
    // Use SDF rendering for anti-aliased rounded corners
    if (_sdfPipelineState && radii.HasRadius()) {
        RecordDebugDraw(rect, BatchType::SDF);
        AddSDFRoundedRect(rect, radii, 0.0f, color);  // borderWidth=0 for fill
    } else {
        RecordDebugDraw(rect, BatchType::Regular);
        AddRoundedRect(rect, radii.MaxRadius(), color);
    }
}

void MetalRenderer::StrokeRect(const Rect& rect, float strokeWidth, const Color& color) {
    // Use SDF rendering when available — produces clean anti-aliased borders
    // under rotation/scale without rasterization artifacts
    if (_sdfPipelineState) {
        RecordDebugDraw(rect, BatchType::SDF);
        AddSDFRoundedRect(rect, 0.0f, strokeWidth, color);
        return;
    }

    // Fallback: geometry-based stroke for non-SDF pipeline
    FlushSDFBatch();
    FlushGradientBatch();

    float hw = strokeWidth / 2.0f;

    // Compute outer and inner rects in LOCAL space (before transform).
    float ox = rect.x - hw, oy = rect.y - hw;
    float ow = rect.width + strokeWidth, oh = rect.height + strokeWidth;
    float ix = rect.x + hw, iy = rect.y + hw;
    float iw = rect.width - strokeWidth, ih = rect.height - strokeWidth;

    // Transform all 8 corners
    Point o0 = _currentTransform.Transform(Point(ox, oy));
    Point o1 = _currentTransform.Transform(Point(ox + ow, oy));
    Point o2 = _currentTransform.Transform(Point(ox + ow, oy + oh));
    Point o3 = _currentTransform.Transform(Point(ox, oy + oh));

    Point i0 = _currentTransform.Transform(Point(ix, iy));
    Point i1 = _currentTransform.Transform(Point(ix + iw, iy));
    Point i2 = _currentTransform.Transform(Point(ix + iw, iy + ih));
    Point i3 = _currentTransform.Transform(Point(ix, iy + ih));

    auto drawStrip = [&](Point a, Point b, Point c, Point d) {
        uint32_t base = static_cast<uint32_t>(_vertices.size());
        AddVertex(a.x, a.y, color);
        AddVertex(b.x, b.y, color);
        AddVertex(c.x, c.y, color);
        AddVertex(d.x, d.y, color);
        AddTriangle(base, base + 1, base + 2);
        AddTriangle(base, base + 2, base + 3);
    };

    drawStrip(o0, o1, i1, i0);
    drawStrip(o1, o2, i2, i1);
    drawStrip(o2, o3, i3, i2);
    drawStrip(o3, o0, i0, i3);
}

void MetalRenderer::StrokeRoundedRect(const Rect& rect, float radius, float strokeWidth, const Color& color) {
    StrokeRoundedRect(rect, CornerRadii(radius), strokeWidth, color);
}

void MetalRenderer::StrokeRoundedRect(const Rect& rect, const CornerRadii& radii, float strokeWidth, const Color& color) {
    // Use SDF rendering for anti-aliased stroke (works for any radius including 0)
    if (_sdfPipelineState) {
        RecordDebugDraw(rect, BatchType::SDF);
        AddSDFRoundedRect(rect, radii, strokeWidth, color);
    } else {
        RecordDebugDraw(rect, BatchType::Regular);
        // Fallback: Draw border as 4 edge rectangles (no rounded corners)
        AddQuad(Rect(rect.x, rect.y, rect.width, strokeWidth), color);
        AddQuad(Rect(rect.x, rect.y + rect.height - strokeWidth, rect.width, strokeWidth), color);
        AddQuad(Rect(rect.x, rect.y + strokeWidth, strokeWidth, rect.height - 2 * strokeWidth), color);
        AddQuad(Rect(rect.x + rect.width - strokeWidth, rect.y + strokeWidth, strokeWidth, rect.height - 2 * strokeWidth), color);
    }
}

void MetalRenderer::AddSDFRoundedRect(const Rect& rect, float radius, float borderWidth, const Color& color) {
    AddSDFRoundedRect(rect, CornerRadii(radius), borderWidth, color);
}

void MetalRenderer::AddSDFRoundedRect(const Rect& rect, const CornerRadii& radii, float borderWidth, const Color& color) {
    // Flush other batches before adding to SDF batch to preserve z-ordering.
    // When textured batch has content, flush ALL batches (including our own) so that
    // earlier SDF elements are drawn before the pending text, which is drawn before us.
    if (!_texturedVertices.empty()) {
        FlushBatch();
        FlushSDFBatch();
        FlushGradientBatch();
        FlushTexturedBatch();
    } else {
        FlushBatch();
        FlushGradientBatch();
    }

    // Extract the 2x2 part of the current transform matrix (rotation/scale/skew)
    float m00 = _currentTransform.m[0];
    float m01 = _currentTransform.m[3];
    float m10 = _currentTransform.m[1];
    float m11 = _currentTransform.m[4];

    // Calculate inverse of 2x2 matrix for the shader
    float det = m00 * m11 - m01 * m10;
    float invM00, invM01, invM10, invM11;
    if (std::abs(det) > 0.0001f) {
        float invDet = 1.0f / det;
        invM00 = m11 * invDet;
        invM01 = -m01 * invDet;
        invM10 = -m10 * invDet;
        invM11 = m00 * invDet;
    } else {
        invM00 = 1.0f;
        invM01 = 0.0f;
        invM10 = 0.0f;
        invM11 = 1.0f;
    }

    // Clamp corner radii to half the smaller rect dimension (CSS behavior).
    // An unclamped radius far past min(w, h)/2 drives the SDF negative
    // everywhere and the quad draws NOTHING (#487: radiusFull 9999 on
    // a plain View was invisible on Metal). D2D's internal clamp is PER-AXIS
    // (radiusX -> w/2, radiusY -> h/2 => a full ellipse, not a pill), so the
    // Windows side clamps the same way explicitly (D2DRenderer
    // ClampedCornerRadius). Parity pinned by js/tests/rounded-rect-pill.test.tsx.
    float maxCornerR = std::max(0.0f, std::min(rect.width, rect.height) * 0.5f);
    float rTL = std::min(radii.topLeft, maxCornerR);
    float rTR = std::min(radii.topRight, maxCornerR);
    float rBR = std::min(radii.bottomRight, maxCornerR);
    float rBL = std::min(radii.bottomLeft, maxCornerR);

    // Scale rect for Retina display (these are the untransformed rect bounds for SDF)
    float sx = rect.x * _scale;
    float sy = rect.y * _scale;
    float sw = rect.width * _scale;
    float sh = rect.height * _scale;
    float sTL = rTL * _scale;
    float sTR = rTR * _scale;
    float sBR = rBR * _scale;
    float sBL = rBL * _scale;
    float sbw = borderWidth * _scale;

    // Compute the transformed center using the full matrix (not just translation)
    // This correctly handles transforms with origin offsets baked in
    Point rectCenter(rect.x + rect.width * 0.5f, rect.y + rect.height * 0.5f);
    Point transformedCenter = _currentTransform.Transform(rectCenter);
    float transformedCenterX = transformedCenter.x * _scale;
    float transformedCenterY = transformedCenter.y * _scale;

    // For the quad vertices, expand to cover the rotated rect
    float halfW = rect.width * 0.5f;
    float halfH = rect.height * 0.5f;
    float diagonal = std::sqrt(halfW * halfW + halfH * halfH);
    float expandedHalfW = diagonal;
    float expandedHalfH = diagonal;

    // Transform the four corners of the expanded quad using the 2x2 part around transformed center
    auto transformCorner = [&](float dx, float dy) -> std::pair<float, float> {
        float px = m00 * dx + m01 * dy + transformedCenterX;
        float py = m10 * dx + m11 * dy + transformedCenterY;
        return {px, py};
    };

    auto [p0x, p0y] = transformCorner(-expandedHalfW * _scale, -expandedHalfH * _scale);
    auto [p1x, p1y] = transformCorner(expandedHalfW * _scale, -expandedHalfH * _scale);
    auto [p2x, p2y] = transformCorner(expandedHalfW * _scale, expandedHalfH * _scale);
    auto [p3x, p3y] = transformCorner(-expandedHalfW * _scale, expandedHalfH * _scale);

    // Apply current opacity to color alpha
    float finalAlpha = color.a * _currentOpacity;

    uint32_t base = static_cast<uint32_t>(_sdfVertices.size());

    // Add 4 vertices for a quad covering the transformed rect
    // The shader uses invTransform to map pixel positions back to local coords for SDF calculation
    // SDFVertex: {x,y, r,g,b,a, rectX,rectY,rectW,rectH, cornerRadiusTL,borderWidth,blurRadius,renderMode,
    //             invM00,invM01,invM10,invM11, centerX,centerY,cornerRadiusTR,cornerRadiusBR,
    //             cornerRadiusBL,pad,pad,pad}
    SDFVertex v0 = {p0x, p0y, color.r, color.g, color.b, finalAlpha, sx, sy, sw, sh, sTL, sbw, 0, 0,
                    invM00, invM01, invM10, invM11, transformedCenterX, transformedCenterY, sTR, sBR,
                    sBL, 0, 0, 0};
    SDFVertex v1 = {p1x, p1y, color.r, color.g, color.b, finalAlpha, sx, sy, sw, sh, sTL, sbw, 0, 0,
                    invM00, invM01, invM10, invM11, transformedCenterX, transformedCenterY, sTR, sBR,
                    sBL, 0, 0, 0};
    SDFVertex v2 = {p2x, p2y, color.r, color.g, color.b, finalAlpha, sx, sy, sw, sh, sTL, sbw, 0, 0,
                    invM00, invM01, invM10, invM11, transformedCenterX, transformedCenterY, sTR, sBR,
                    sBL, 0, 0, 0};
    SDFVertex v3 = {p3x, p3y, color.r, color.g, color.b, finalAlpha, sx, sy, sw, sh, sTL, sbw, 0, 0,
                    invM00, invM01, invM10, invM11, transformedCenterX, transformedCenterY, sTR, sBR,
                    sBL, 0, 0, 0};

    _sdfVertices.push_back(v0);
    _sdfVertices.push_back(v1);
    _sdfVertices.push_back(v2);
    _sdfVertices.push_back(v3);

    // Two triangles for the quad
    _sdfIndices.push_back(base);
    _sdfIndices.push_back(base + 1);
    _sdfIndices.push_back(base + 2);
    _sdfIndices.push_back(base);
    _sdfIndices.push_back(base + 2);
    _sdfIndices.push_back(base + 3);
}

void MetalRenderer::FillRoundedRectShadow(const Rect& rect, float radius, const BoxShadow& shadow) {
    if (!_sdfPipelineState) return;

    // Drain the pending batches first, exactly as AddSDFRoundedRect does.
    // Without this the ancestor's plain background quad is still sitting in the
    // REGULAR batch when these SDF vertices are appended, and the fixed
    // end-of-frame flush order then paints that background OVER the shadow -
    // so a shadow on an element under a non-rounded background silently
    // vanishes. It only looked fine because real node chrome is full of
    // rounded rects, and any EARLIER AddSDFRoundedRect call drains the batch
    // as a side effect. Verified: a lone glow is invisible, the same glow with
    // an earlier rounded-rect sibling renders (#596 harness unblock).
    if (!_texturedVertices.empty()) {
        FlushBatch();
        FlushSDFBatch();
        FlushGradientBatch();
        FlushTexturedBatch();
    } else {
        FlushBatch();
        FlushGradientBatch();
    }

    if (shadow.inset) {
        // Inset shadow: compute both element and shadow rects in world space,
        // transform both so offset/spread scale correctly with viewport zoom.
        Rect elemScreen = ApplyCurrentTransform(rect);

        // Shadow shape in world space: offset and shrunk by spread
        Rect shadowWorld(
            rect.x + shadow.offsetX + shadow.spreadRadius,
            rect.y + shadow.offsetY + shadow.spreadRadius,
            std::max(0.0f, rect.width - shadow.spreadRadius * 2),
            std::max(0.0f, rect.height - shadow.spreadRadius * 2)
        );
        Rect shadowScreen = ApplyCurrentTransform(shadowWorld);

        // Scale for Retina
        float sx = elemScreen.x * _scale;
        float sy = elemScreen.y * _scale;
        float sw = elemScreen.width * _scale;
        float sh = elemScreen.height * _scale;

        // Zoom scale: ratio of transformed to original size
        float zoomScale = (rect.width > 0) ? (elemScreen.width / rect.width) : 1.0f;
        // Corner radius and blur must scale with zoom to match the element's border
        float sr = radius * _scale * zoomScale;
        float sBlur = shadow.blurRadius * _scale * zoomScale;

        // Screen-space offset: center-to-center difference between transformed rects
        float sOffsetX = (shadowScreen.x + shadowScreen.width * 0.5f) * _scale
                       - (sx + sw * 0.5f);
        float sOffsetY = (shadowScreen.y + shadowScreen.height * 0.5f) * _scale
                       - (sy + sh * 0.5f);

        // Screen-space spread: half the width difference between element and shadow
        float sSpread = (sw - shadowScreen.width * _scale) * 0.5f;

        float finalAlpha = shadow.color.a * _currentOpacity;
        uint32_t base = static_cast<uint32_t>(_sdfVertices.size());

        float centerX = sx + sw * 0.5f;
        float centerY = sy + sh * 0.5f;
        // renderMode=2 triggers inset path in shader
        // extraParams.yzw = inset offset X, offset Y, spread (stored in sdfPad1/2/3)
        SDFVertex v0 = {sx, sy, shadow.color.r, shadow.color.g, shadow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sBlur, 2,
                        1, 0, 0, 1, centerX, centerY, sr, sr, sr, sOffsetX, sOffsetY, sSpread};
        SDFVertex v1 = {sx + sw, sy, shadow.color.r, shadow.color.g, shadow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sBlur, 2,
                        1, 0, 0, 1, centerX, centerY, sr, sr, sr, sOffsetX, sOffsetY, sSpread};
        SDFVertex v2 = {sx + sw, sy + sh, shadow.color.r, shadow.color.g, shadow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sBlur, 2,
                        1, 0, 0, 1, centerX, centerY, sr, sr, sr, sOffsetX, sOffsetY, sSpread};
        SDFVertex v3 = {sx, sy + sh, shadow.color.r, shadow.color.g, shadow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sBlur, 2,
                        1, 0, 0, 1, centerX, centerY, sr, sr, sr, sOffsetX, sOffsetY, sSpread};

        _sdfVertices.push_back(v0);
        _sdfVertices.push_back(v1);
        _sdfVertices.push_back(v2);
        _sdfVertices.push_back(v3);

        _sdfIndices.push_back(base);
        _sdfIndices.push_back(base + 1);
        _sdfIndices.push_back(base + 2);
        _sdfIndices.push_back(base);
        _sdfIndices.push_back(base + 2);
        _sdfIndices.push_back(base + 3);
        return;
    }

    // Outer shadow: expand rect by spread radius and offset by shadow offset
    Rect shadowRect(
        rect.x + shadow.offsetX - shadow.spreadRadius,
        rect.y + shadow.offsetY - shadow.spreadRadius,
        rect.width + shadow.spreadRadius * 2,
        rect.height + shadow.spreadRadius * 2
    );

    // ROTATION (#596), as FillRoundedRectGlow above: an AABB with an IDENTITY
    // inverse would keep a rotated element's drop shadow axis-aligned and
    // inflated to its bounding box. Mirrors AddSDFRoundedRect: local rect, real
    // inverse 2x2, transformed centre, quad expanded in local units before the
    // 2x2 rotates it.
    //
    // The offset is applied in LOCAL space (it is baked into shadowRect above),
    // which is what CSS means by a drop shadow on a rotated element: the
    // offset rotates with the box rather than staying screen-down.
    float m00 = _currentTransform.m[0];
    float m01 = _currentTransform.m[3];
    float m10 = _currentTransform.m[1];
    float m11 = _currentTransform.m[4];

    float det = m00 * m11 - m01 * m10;
    float invM00, invM01, invM10, invM11;
    if (std::abs(det) > 0.0001f) {
        float invDet = 1.0f / det;
        invM00 = m11 * invDet;
        invM01 = -m01 * invDet;
        invM10 = -m10 * invDet;
        invM11 = m00 * invDet;
    } else {
        invM00 = 1.0f; invM01 = 0.0f; invM10 = 0.0f; invM11 = 1.0f;
    }

    float maxCornerR = std::max(0.0f, std::min(shadowRect.width, shadowRect.height) * 0.5f);
    float sx = shadowRect.x * _scale;
    float sy = shadowRect.y * _scale;
    float sw = shadowRect.width * _scale;
    float sh = shadowRect.height * _scale;
    float sr = std::min(radius, maxCornerR) * _scale;
    float sBlur = shadow.blurRadius * _scale;

    Point shadowCenter(shadowRect.x + shadowRect.width * 0.5f,
                       shadowRect.y + shadowRect.height * 0.5f);
    Point transformedCenter = _currentTransform.Transform(shadowCenter);
    float centerX = transformedCenter.x * _scale;
    float centerY = transformedCenter.y * _scale;

    float halfW = shadowRect.width * 0.5f;
    float halfH = shadowRect.height * 0.5f;
    float expandedHalf = (std::sqrt(halfW * halfW + halfH * halfH) + shadow.blurRadius) * _scale;

    auto transformCorner = [&](float dx, float dy) -> std::pair<float, float> {
        return {m00 * dx + m01 * dy + centerX, m10 * dx + m11 * dy + centerY};
    };
    auto [p0x, p0y] = transformCorner(-expandedHalf, -expandedHalf);
    auto [p1x, p1y] = transformCorner(expandedHalf, -expandedHalf);
    auto [p2x, p2y] = transformCorner(expandedHalf, expandedHalf);
    auto [p3x, p3y] = transformCorner(-expandedHalf, expandedHalf);

    // Apply current opacity to shadow color alpha
    float finalAlpha = shadow.color.a * _currentOpacity;

    uint32_t base = static_cast<uint32_t>(_sdfVertices.size());

    SDFVertex v0 = {p0x, p0y, shadow.color.r, shadow.color.g, shadow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sBlur, 0,
                    invM00, invM01, invM10, invM11, centerX, centerY, sr, sr, sr, 0, 0, 0};
    SDFVertex v1 = {p1x, p1y, shadow.color.r, shadow.color.g, shadow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sBlur, 0,
                    invM00, invM01, invM10, invM11, centerX, centerY, sr, sr, sr, 0, 0, 0};
    SDFVertex v2 = {p2x, p2y, shadow.color.r, shadow.color.g, shadow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sBlur, 0,
                    invM00, invM01, invM10, invM11, centerX, centerY, sr, sr, sr, 0, 0, 0};
    SDFVertex v3 = {p3x, p3y, shadow.color.r, shadow.color.g, shadow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sBlur, 0,
                    invM00, invM01, invM10, invM11, centerX, centerY, sr, sr, sr, 0, 0, 0};

    _sdfVertices.push_back(v0);
    _sdfVertices.push_back(v1);
    _sdfVertices.push_back(v2);
    _sdfVertices.push_back(v3);

    _sdfIndices.push_back(base);
    _sdfIndices.push_back(base + 1);
    _sdfIndices.push_back(base + 2);
    _sdfIndices.push_back(base);
    _sdfIndices.push_back(base + 2);
    _sdfIndices.push_back(base + 3);
}

void MetalRenderer::FillRoundedRectGlow(const Rect& rect, float radius, const Glow& glow) {
    if (!_sdfPipelineState) return;

    // Drain the pending batches first, exactly as AddSDFRoundedRect does.
    // Without this the ancestor's plain background quad is still sitting in the
    // REGULAR batch when these SDF vertices are appended, and the fixed
    // end-of-frame flush order then paints that background OVER the shadow -
    // so a shadow on an element under a non-rounded background silently
    // vanishes. It only looked fine because real node chrome is full of
    // rounded rects, and any EARLIER AddSDFRoundedRect call drains the batch
    // as a side effect. Verified: a lone glow is invisible, the same glow with
    // an earlier rounded-rect sibling renders (#596 harness unblock).
    if (!_texturedVertices.empty()) {
        FlushBatch();
        FlushSDFBatch();
        FlushGradientBatch();
        FlushTexturedBatch();
    } else {
        FlushBatch();
        FlushGradientBatch();
    }

    // ROTATION (#596): the distance field is evaluated against the local rect
    // through the real inverse; the rotated rect's AABB with an IDENTITY inverse
    // kept the glow axis-aligned (and inflated) while the body rotated. D2D draws
    // in local coords under SetTransform, so on Windows glow and body share one
    // transform.
    //
    // Mirrors AddSDFRoundedRect exactly: untransformed rect as the SDF bounds,
    // the real inverse 2x2 so the shader can map fragments back to local
    // space, the transformed centre, and a quad expanded in LOCAL units before
    // the 2x2 rotates it into screen space.
    float m00 = _currentTransform.m[0];
    float m01 = _currentTransform.m[3];
    float m10 = _currentTransform.m[1];
    float m11 = _currentTransform.m[4];

    float det = m00 * m11 - m01 * m10;
    float invM00, invM01, invM10, invM11;
    if (std::abs(det) > 0.0001f) {
        float invDet = 1.0f / det;
        invM00 = m11 * invDet;
        invM01 = -m01 * invDet;
        invM10 = -m10 * invDet;
        invM11 = m00 * invDet;
    } else {
        invM00 = 1.0f; invM01 = 0.0f; invM10 = 0.0f; invM11 = 1.0f;
    }

    // Untransformed bounds, in local units. The corner and glow radii are
    // local too now that the SDF runs in local space - the old transformScale
    // multipliers existed only to compensate for working in screen space, and
    // keeping them here would double-count the zoom.
    float maxCornerR = std::max(0.0f, std::min(rect.width, rect.height) * 0.5f);
    float sx = rect.x * _scale;
    float sy = rect.y * _scale;
    float sw = rect.width * _scale;
    float sh = rect.height * _scale;
    float sr = std::min(radius, maxCornerR) * _scale;
    float sGlow = glow.radius * _scale;

    Point rectCenter(rect.x + rect.width * 0.5f, rect.y + rect.height * 0.5f);
    Point transformedCenter = _currentTransform.Transform(rectCenter);
    float centerX = transformedCenter.x * _scale;
    float centerY = transformedCenter.y * _scale;

    // Quad half-extent: the rect's diagonal plus the glow reach, so the
    // fragment coverage survives any rotation.
    float halfW = rect.width * 0.5f;
    float halfH = rect.height * 0.5f;
    float expandedHalf = (std::sqrt(halfW * halfW + halfH * halfH) + glow.radius) * _scale;

    auto transformCorner = [&](float dx, float dy) -> std::pair<float, float> {
        return {m00 * dx + m01 * dy + centerX, m10 * dx + m11 * dy + centerY};
    };
    auto [p0x, p0y] = transformCorner(-expandedHalf, -expandedHalf);
    auto [p1x, p1y] = transformCorner(expandedHalf, -expandedHalf);
    auto [p2x, p2y] = transformCorner(expandedHalf, expandedHalf);
    auto [p3x, p3y] = transformCorner(-expandedHalf, expandedHalf);

    float finalAlpha = glow.color.a * _currentOpacity;
    uint32_t base = static_cast<uint32_t>(_sdfVertices.size());

    // renderMode = 1.0 for glow (outer only)
    SDFVertex v0 = {p0x, p0y, glow.color.r, glow.color.g, glow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sGlow, 1.0f,
                    invM00, invM01, invM10, invM11, centerX, centerY, sr, sr, sr, 0, 0, 0};
    SDFVertex v1 = {p1x, p1y, glow.color.r, glow.color.g, glow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sGlow, 1.0f,
                    invM00, invM01, invM10, invM11, centerX, centerY, sr, sr, sr, 0, 0, 0};
    SDFVertex v2 = {p2x, p2y, glow.color.r, glow.color.g, glow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sGlow, 1.0f,
                    invM00, invM01, invM10, invM11, centerX, centerY, sr, sr, sr, 0, 0, 0};
    SDFVertex v3 = {p3x, p3y, glow.color.r, glow.color.g, glow.color.b, finalAlpha, sx, sy, sw, sh, sr, 0, sGlow, 1.0f,
                    invM00, invM01, invM10, invM11, centerX, centerY, sr, sr, sr, 0, 0, 0};

    _sdfVertices.push_back(v0);
    _sdfVertices.push_back(v1);
    _sdfVertices.push_back(v2);
    _sdfVertices.push_back(v3);

    _sdfIndices.push_back(base);
    _sdfIndices.push_back(base + 1);
    _sdfIndices.push_back(base + 2);
    _sdfIndices.push_back(base);
    _sdfIndices.push_back(base + 2);
    _sdfIndices.push_back(base + 3);
}

void MetalRenderer::FlushSDFBatch() {
    if (_sdfVertices.empty() || !_frameTarget || !_commandBuffer || !_sdfPipelineState || !_msaaTexture) return;

    // Track render stats
    _currentStats.drawCalls++;
    _currentStats.drawCallsSDF++;
    _currentStats.verticesSDF += static_cast<int>(_sdfVertices.size());
    _currentStats.totalVertices += static_cast<int>(_sdfVertices.size());
    _currentStats.totalIndices += static_cast<int>(_sdfIndices.size());

    id<MTLRenderPipelineState> sdfPipeline = (__bridge id<MTLRenderPipelineState>)_sdfPipelineState;

    id<MTLRenderCommandEncoder> encoder = (__bridge id<MTLRenderCommandEncoder>)AcquireRenderEncoder();
    [encoder setRenderPipelineState:sdfPipeline];
    [encoder setViewport:(MTLViewport){ 0, 0,
        static_cast<double>(_width) * _scale,
        static_cast<double>(_height) * _scale, 0, 1 }];

    // Apply scissor rect if clipping is active
    if (_hasClip) {
        MTLScissorRect scissor;
        scissor.x = static_cast<NSUInteger>(std::max(0.0f, _currentClip.x * _scale));
        scissor.y = static_cast<NSUInteger>(std::max(0.0f, _currentClip.y * _scale));
        scissor.width = static_cast<NSUInteger>(std::max(1.0f, _currentClip.width * _scale));
        scissor.height = static_cast<NSUInteger>(std::max(1.0f, _currentClip.height * _scale));
        NSUInteger texWidth = static_cast<NSUInteger>(_width * _scale);
        NSUInteger texHeight = static_cast<NSUInteger>(_height * _scale);
        scissor.x = std::min(scissor.x, texWidth > 0 ? texWidth - 1 : 0);
        scissor.y = std::min(scissor.y, texHeight > 0 ? texHeight - 1 : 0);
        scissor.width = std::min(scissor.width, texWidth - scissor.x);
        scissor.height = std::min(scissor.height, texHeight - scissor.y);
        [encoder setScissorRect:scissor];
    }

    // Create vertex and index buffers from pool
    size_t vertexDataSize = _sdfVertices.size() * sizeof(SDFVertex);
    id<MTLBuffer> vertexBuffer = (__bridge id<MTLBuffer>)_bufferPool->Acquire(vertexDataSize);
    memcpy([vertexBuffer contents], _sdfVertices.data(), vertexDataSize);

    size_t indexDataSize = _sdfIndices.size() * sizeof(uint32_t);
    id<MTLBuffer> indexBuffer = (__bridge id<MTLBuffer>)_bufferPool->Acquire(indexDataSize);
    memcpy([indexBuffer contents], _sdfIndices.data(), indexDataSize);

    // Set uniforms (viewport size in pixels)
    float uniforms[2] = { static_cast<float>(_width) * _scale, static_cast<float>(_height) * _scale };
    [encoder setVertexBytes:uniforms length:sizeof(uniforms) atIndex:1];

    // Bind SDF clip uniforms
    struct { uint32_t clipCount; uint32_t _pad[3]; SdfClipRect clips[8]; } clipUniforms = {};
    clipUniforms.clipCount = static_cast<uint32_t>(std::min(_sdfClipStack.size(), size_t(8)));
    for (uint32_t i = 0; i < clipUniforms.clipCount; i++) clipUniforms.clips[i] = _sdfClipStack[i];
    [encoder setFragmentBytes:&clipUniforms length:sizeof(clipUniforms) atIndex:2];

    // Draw
    [encoder setVertexBuffer:vertexBuffer offset:0 atIndex:0];
    [encoder drawIndexedPrimitives:MTLPrimitiveTypeTriangle
                        indexCount:_sdfIndices.size()
                         indexType:MTLIndexTypeUInt32
                       indexBuffer:indexBuffer
                 indexBufferOffset:0];

    _sdfVertices.clear();
    _sdfIndices.clear();
}

void MetalRenderer::FlushGradientBatch() {
    if (_gradientVertices.empty() || !_frameTarget || !_commandBuffer || !_gradientPipelineState || !_msaaTexture) return;

    // Track render stats
    _currentStats.drawCalls++;
    _currentStats.drawCallsGradient++;
    _currentStats.verticesGradient += static_cast<int>(_gradientVertices.size());
    _currentStats.totalVertices += static_cast<int>(_gradientVertices.size());
    _currentStats.totalIndices += static_cast<int>(_gradientIndices.size());

    id<MTLRenderPipelineState> gradientPipeline = (__bridge id<MTLRenderPipelineState>)_gradientPipelineState;

    id<MTLRenderCommandEncoder> encoder = (__bridge id<MTLRenderCommandEncoder>)AcquireRenderEncoder();
    [encoder setRenderPipelineState:gradientPipeline];
    [encoder setViewport:(MTLViewport){ 0, 0,
        static_cast<double>(_width) * _scale,
        static_cast<double>(_height) * _scale, 0, 1 }];

    // Apply scissor rect if clipping is active
    if (_hasClip) {
        MTLScissorRect scissor;
        scissor.x = static_cast<NSUInteger>(std::max(0.0f, _currentClip.x * _scale));
        scissor.y = static_cast<NSUInteger>(std::max(0.0f, _currentClip.y * _scale));
        scissor.width = static_cast<NSUInteger>(std::max(1.0f, _currentClip.width * _scale));
        scissor.height = static_cast<NSUInteger>(std::max(1.0f, _currentClip.height * _scale));
        NSUInteger texWidth = static_cast<NSUInteger>(_width * _scale);
        NSUInteger texHeight = static_cast<NSUInteger>(_height * _scale);
        scissor.x = std::min(scissor.x, texWidth > 0 ? texWidth - 1 : 0);
        scissor.y = std::min(scissor.y, texHeight > 0 ? texHeight - 1 : 0);
        scissor.width = std::min(scissor.width, texWidth - scissor.x);
        scissor.height = std::min(scissor.height, texHeight - scissor.y);
        [encoder setScissorRect:scissor];
    }

    // Create vertex and index buffers from pool
    size_t vertexDataSize = _gradientVertices.size() * sizeof(GradientVertex);
    id<MTLBuffer> vertexBuffer = (__bridge id<MTLBuffer>)_bufferPool->Acquire(vertexDataSize);
    memcpy([vertexBuffer contents], _gradientVertices.data(), vertexDataSize);

    size_t indexDataSize = _gradientIndices.size() * sizeof(uint32_t);
    id<MTLBuffer> indexBuffer = (__bridge id<MTLBuffer>)_bufferPool->Acquire(indexDataSize);
    memcpy([indexBuffer contents], _gradientIndices.data(), indexDataSize);

    // Set uniforms (viewport size in pixels)
    float uniforms[2] = { static_cast<float>(_width) * _scale, static_cast<float>(_height) * _scale };
    [encoder setVertexBytes:uniforms length:sizeof(uniforms) atIndex:1];

    // Bind SDF clip uniforms
    struct { uint32_t clipCount; uint32_t _pad[3]; SdfClipRect clips[8]; } clipUniforms = {};
    clipUniforms.clipCount = static_cast<uint32_t>(std::min(_sdfClipStack.size(), size_t(8)));
    for (uint32_t i = 0; i < clipUniforms.clipCount; i++) clipUniforms.clips[i] = _sdfClipStack[i];
    [encoder setFragmentBytes:&clipUniforms length:sizeof(clipUniforms) atIndex:2];

    // Draw
    [encoder setVertexBuffer:vertexBuffer offset:0 atIndex:0];
    [encoder drawIndexedPrimitives:MTLPrimitiveTypeTriangle
                        indexCount:_gradientIndices.size()
                         indexType:MTLIndexTypeUInt32
                       indexBuffer:indexBuffer
                 indexBufferOffset:0];

    _gradientVertices.clear();
    _gradientIndices.clear();
}

void MetalRenderer::FlushTexturedBatch() {
    if (_texturedVertices.empty() || !_currentBatchTexture || !_frameTarget || !_commandBuffer || !_texturedPipelineState || !_msaaTexture) return;

    // Track render stats
    _currentStats.drawCalls++;
    _currentStats.drawCallsTextured++;
    _currentStats.totalVertices += static_cast<int>(_texturedVertices.size());
    _currentStats.totalIndices += static_cast<int>(_texturedIndices.size());

    id<MTLRenderPipelineState> texturedPipeline = (__bridge id<MTLRenderPipelineState>)
        ((_texturedReplace && _texturedReplacePipelineState) ? _texturedReplacePipelineState : _texturedPipelineState);
    id<MTLTexture> mtlTexture = (__bridge id<MTLTexture>)_currentBatchTexture;

    id<MTLRenderCommandEncoder> encoder = (__bridge id<MTLRenderCommandEncoder>)AcquireRenderEncoder();
    [encoder setRenderPipelineState:texturedPipeline];
    [encoder setViewport:(MTLViewport){ 0, 0,
        static_cast<double>(_width) * _scale,
        static_cast<double>(_height) * _scale, 0, 1 }];

    // Apply scissor rect if clipping is active
    if (_hasClip) {
        MTLScissorRect scissor;
        scissor.x = static_cast<NSUInteger>(std::max(0.0f, _currentClip.x * _scale));
        scissor.y = static_cast<NSUInteger>(std::max(0.0f, _currentClip.y * _scale));
        scissor.width = static_cast<NSUInteger>(std::max(1.0f, _currentClip.width * _scale));
        scissor.height = static_cast<NSUInteger>(std::max(1.0f, _currentClip.height * _scale));
        NSUInteger texWidth = static_cast<NSUInteger>(_width * _scale);
        NSUInteger texHeight = static_cast<NSUInteger>(_height * _scale);
        scissor.x = std::min(scissor.x, texWidth > 0 ? texWidth - 1 : 0);
        scissor.y = std::min(scissor.y, texHeight > 0 ? texHeight - 1 : 0);
        scissor.width = std::min(scissor.width, texWidth - scissor.x);
        scissor.height = std::min(scissor.height, texHeight - scissor.y);
        [encoder setScissorRect:scissor];
    }

    // Create vertex and index buffers from pool
    size_t vertexDataSize = _texturedVertices.size() * sizeof(TexturedVertex);
    id<MTLBuffer> vertexBuffer = (__bridge id<MTLBuffer>)_bufferPool->Acquire(vertexDataSize);
    memcpy([vertexBuffer contents], _texturedVertices.data(), vertexDataSize);

    size_t indexDataSize = _texturedIndices.size() * sizeof(uint32_t);
    id<MTLBuffer> indexBuffer = (__bridge id<MTLBuffer>)_bufferPool->Acquire(indexDataSize);
    memcpy([indexBuffer contents], _texturedIndices.data(), indexDataSize);

    // Set uniforms (viewport size in pixels)
    float uniforms[2] = { static_cast<float>(_width) * _scale, static_cast<float>(_height) * _scale };
    [encoder setVertexBytes:uniforms length:sizeof(uniforms) atIndex:1];

    // Set texture
    [encoder setFragmentTexture:mtlTexture atIndex:0];

    // Sampler is resolved per batch at AddTexturedQuadUV time into
    // `_currentBatchNearest` (#336): Default quads keep the legacy
    // `_scale > 2.0` choice, Pixelated quads (image-node display) compute true
    // texel magnification and go nearest only when magnified past threshold.
    id<MTLSamplerState> sampler = (__bridge id<MTLSamplerState>)(_currentBatchNearest ? _nearestSamplerState : _linearSamplerState);
    [encoder setFragmentSamplerState:sampler atIndex:0];

    // Bind SDF clip uniforms
    struct { uint32_t clipCount; uint32_t _pad[3]; SdfClipRect clips[8]; } clipUniforms = {};
    clipUniforms.clipCount = static_cast<uint32_t>(std::min(_sdfClipStack.size(), size_t(8)));
    for (uint32_t i = 0; i < clipUniforms.clipCount; i++) clipUniforms.clips[i] = _sdfClipStack[i];
    [encoder setFragmentBytes:&clipUniforms length:sizeof(clipUniforms) atIndex:2];

    // Bind luminance-as-alpha flag
    float lumFlag = _currentBatchLuminanceAsAlpha ? 1.0f : 0.0f;
    [encoder setFragmentBytes:&lumFlag length:sizeof(lumFlag) atIndex:3];

    // Draw
    [encoder setVertexBuffer:vertexBuffer offset:0 atIndex:0];
    [encoder drawIndexedPrimitives:MTLPrimitiveTypeTriangle
                        indexCount:_texturedIndices.size()
                         indexType:MTLIndexTypeUInt32
                       indexBuffer:indexBuffer
                 indexBufferOffset:0];

    _texturedVertices.clear();
    _texturedIndices.clear();
    _currentBatchTexture = nullptr;
}

void MetalRenderer::AddTexturedQuadUV(const Rect& rect, float u0, float v0, float u1, float v1,
                                       void* texture, const Color& tint, bool luminanceAsAlpha,
                                       TextureFilter filter) {
    if (!texture) return;

    // Transform corners (same as current DrawTexturedQuad)
    float finalAlpha = tint.a * _currentOpacity;

    Point p0 = _currentTransform.Transform(Point(rect.x, rect.y));
    Point p1 = _currentTransform.Transform(Point(rect.x + rect.width, rect.y));
    Point p2 = _currentTransform.Transform(Point(rect.x + rect.width, rect.y + rect.height));
    Point p3 = _currentTransform.Transform(Point(rect.x, rect.y + rect.height));

    p0.x *= _scale; p0.y *= _scale;
    p1.x *= _scale; p1.y *= _scale;
    p2.x *= _scale; p2.y *= _scale;
    p3.x *= _scale; p3.y *= _scale;

    // Resolve nearest-vs-linear for this quad (#336). Default keeps the legacy
    // device-scale heuristic so text and every existing caller are unchanged.
    // Pixelated computes the true on-screen magnification (device pixels per
    // sampled texel) from the transformed quad + the texture's texel size, and
    // goes nearest from the threshold up (so zoom-out stays linear /
    // un-aliased).
    bool useNearest = (_scale > 2.0f);
    if (filter == TextureFilter::Pixelated) {
        id<MTLTexture> mtlTex = (__bridge id<MTLTexture>)texture;
        float texW = static_cast<float>(mtlTex.width)  * std::fabs(u1 - u0);
        float texH = static_cast<float>(mtlTex.height) * std::fabs(v1 - v0);
        float screenW = static_cast<float>(std::hypot(p1.x - p0.x, p1.y - p0.y));
        float screenH = static_cast<float>(std::hypot(p3.x - p0.x, p3.y - p0.y));
        float magX = texW > 0.0f ? screenW / texW : 0.0f;
        float magY = texH > 0.0f ? screenH / texH : 0.0f;
        useNearest = std::max(magX, magY) >= kPixelatedMagnificationThreshold;
    }

    // Flush the current batch when the texture, luminance flag, OR resolved
    // filter changes — all three are part of the batch key.
    //
    // Flush the OTHER batches first (regular, SDF, gradient), the same order
    // PushClip / PopClip use. Any geometry pending in them was submitted
    // BEFORE the pending textured quads (AddQuad / AddSDFRoundedRect flush
    // textured when they add on top of it), so it must land under them.
    // Flushing only the textured batch here drew that text first and let a
    // rounded background submitted earlier paint OVER it. Field repro
    // (2026-09-08, #619): a hierarchy row's label vanished once its remove
    // glyph moved to a second atlas page - the page switch mid-row flushed
    // the label while the row's SDF highlight was still pending.
    if (texture != _currentBatchTexture
        || luminanceAsAlpha != _currentBatchLuminanceAsAlpha
        || useNearest != _currentBatchNearest) {
        if (!_texturedVertices.empty()) {
            FlushBatch();
            FlushSDFBatch();
            FlushGradientBatch();
        }
        FlushTexturedBatch();
        _currentBatchTexture = texture;
        _currentBatchLuminanceAsAlpha = luminanceAsAlpha;
        _currentBatchNearest = useNearest;
    }

    uint32_t base = static_cast<uint32_t>(_texturedVertices.size());

    _texturedVertices.push_back({(float)p0.x, (float)p0.y, u0, v0, tint.r, tint.g, tint.b, finalAlpha});
    _texturedVertices.push_back({(float)p1.x, (float)p1.y, u1, v0, tint.r, tint.g, tint.b, finalAlpha});
    _texturedVertices.push_back({(float)p2.x, (float)p2.y, u1, v1, tint.r, tint.g, tint.b, finalAlpha});
    _texturedVertices.push_back({(float)p3.x, (float)p3.y, u0, v1, tint.r, tint.g, tint.b, finalAlpha});

    _texturedIndices.push_back(base);
    _texturedIndices.push_back(base + 1);
    _texturedIndices.push_back(base + 2);
    _texturedIndices.push_back(base);
    _texturedIndices.push_back(base + 2);
    _texturedIndices.push_back(base + 3);
}

void MetalRenderer::FillRoundedRectLinearGradient(const Rect& rect, float radius, const LinearGradient& gradient) {
    FillRoundedRectLinearGradient(rect, CornerRadii(radius), gradient);
}

void MetalRenderer::FillRoundedRectLinearGradient(const Rect& rect, const CornerRadii& radii, const LinearGradient& gradient) {
    if (!_gradientPipelineState || gradient.stopCount < 2) return;

    RecordDebugDraw(rect, BatchType::Gradient);

    // Flush other batches before adding to gradient batch to preserve z-ordering
    if (!_texturedVertices.empty()) {
        FlushBatch();
        FlushSDFBatch();
        FlushGradientBatch();
        FlushTexturedBatch();
    } else {
        FlushBatch();
        FlushSDFBatch();
    }

    Rect r = ApplyCurrentTransform(rect);

    // Scale for Retina display
    float sx = r.x * _scale;
    float sy = r.y * _scale;
    float sw = r.width * _scale;
    float sh = r.height * _scale;
    float sTL = radii.topLeft * _scale;
    float sTR = radii.topRight * _scale;
    float sBR = radii.bottomRight * _scale;
    float sBL = radii.bottomLeft * _scale;

    // Convert angle from degrees to radians
    const float pi = 3.14159265358979f;
    float angleRad = gradient.angle * pi / 180.0f;

    // Get start and end colors (for 2-stop gradient)
    const Color& c0 = gradient.stops[0].color;
    const Color& c1 = gradient.stops[gradient.stopCount - 1].color;

    // Apply opacity
    float a0 = c0.a * _currentOpacity;
    float a1 = c1.a * _currentOpacity;

    uint32_t base = static_cast<uint32_t>(_gradientVertices.size());

    // GradientVertex: {x,y, u,v, rectX,rectY,rectW,rectH,
    //   cornerRadiusTL,gradientType,cornerRadiusTR,cornerRadiusBR,
    //   angle,centerX,centerY,cornerRadiusBL, radiusX,radiusY,
    //   r0,g0,b0,a0, r1,g1,b1,a1}
    GradientVertex v0 = {sx, sy, 0.0f, 0.0f, sx, sy, sw, sh, sTL, 0.0f, sTR, sBR, angleRad, 0.5f, 0.5f, sBL, 0.5f, 0.5f,
                         c0.r, c0.g, c0.b, a0, c1.r, c1.g, c1.b, a1};
    GradientVertex v1 = {sx + sw, sy, 1.0f, 0.0f, sx, sy, sw, sh, sTL, 0.0f, sTR, sBR, angleRad, 0.5f, 0.5f, sBL, 0.5f, 0.5f,
                         c0.r, c0.g, c0.b, a0, c1.r, c1.g, c1.b, a1};
    GradientVertex v2 = {sx + sw, sy + sh, 1.0f, 1.0f, sx, sy, sw, sh, sTL, 0.0f, sTR, sBR, angleRad, 0.5f, 0.5f, sBL, 0.5f, 0.5f,
                         c0.r, c0.g, c0.b, a0, c1.r, c1.g, c1.b, a1};
    GradientVertex v3 = {sx, sy + sh, 0.0f, 1.0f, sx, sy, sw, sh, sTL, 0.0f, sTR, sBR, angleRad, 0.5f, 0.5f, sBL, 0.5f, 0.5f,
                         c0.r, c0.g, c0.b, a0, c1.r, c1.g, c1.b, a1};

    _gradientVertices.push_back(v0);
    _gradientVertices.push_back(v1);
    _gradientVertices.push_back(v2);
    _gradientVertices.push_back(v3);

    _gradientIndices.push_back(base);
    _gradientIndices.push_back(base + 1);
    _gradientIndices.push_back(base + 2);
    _gradientIndices.push_back(base);
    _gradientIndices.push_back(base + 2);
    _gradientIndices.push_back(base + 3);
}

void MetalRenderer::FillRoundedRectRadialGradient(const Rect& rect, float radius, const RadialGradient& gradient) {
    FillRoundedRectRadialGradient(rect, CornerRadii(radius), gradient);
}

void MetalRenderer::FillRoundedRectRadialGradient(const Rect& rect, const CornerRadii& radii, const RadialGradient& gradient) {
    if (!_gradientPipelineState || gradient.stopCount < 2) return;

    RecordDebugDraw(rect, BatchType::Gradient);

    // Flush other batches before adding to gradient batch to preserve z-ordering
    FlushBatch();
    FlushSDFBatch();
    FlushTexturedBatch();

    Rect r = ApplyCurrentTransform(rect);

    // Scale for Retina display
    float sx = r.x * _scale;
    float sy = r.y * _scale;
    float sw = r.width * _scale;
    float sh = r.height * _scale;
    float sTL = radii.topLeft * _scale;
    float sTR = radii.topRight * _scale;
    float sBR = radii.bottomRight * _scale;
    float sBL = radii.bottomLeft * _scale;

    // Get center and edge colors (for 2-stop gradient)
    const Color& c0 = gradient.stops[0].color;
    const Color& c1 = gradient.stops[gradient.stopCount - 1].color;

    // Apply opacity
    float a0 = c0.a * _currentOpacity;
    float a1 = c1.a * _currentOpacity;

    uint32_t base = static_cast<uint32_t>(_gradientVertices.size());

    // Create 4 vertices for the quad with UV coordinates
    GradientVertex v0 = {sx, sy, 0.0f, 0.0f, sx, sy, sw, sh, sTL, 1.0f, sTR, sBR, 0.0f,
                         gradient.centerX, gradient.centerY, sBL, gradient.radiusX, gradient.radiusY,
                         c0.r, c0.g, c0.b, a0, c1.r, c1.g, c1.b, a1};
    GradientVertex v1 = {sx + sw, sy, 1.0f, 0.0f, sx, sy, sw, sh, sTL, 1.0f, sTR, sBR, 0.0f,
                         gradient.centerX, gradient.centerY, sBL, gradient.radiusX, gradient.radiusY,
                         c0.r, c0.g, c0.b, a0, c1.r, c1.g, c1.b, a1};
    GradientVertex v2 = {sx + sw, sy + sh, 1.0f, 1.0f, sx, sy, sw, sh, sTL, 1.0f, sTR, sBR, 0.0f,
                         gradient.centerX, gradient.centerY, sBL, gradient.radiusX, gradient.radiusY,
                         c0.r, c0.g, c0.b, a0, c1.r, c1.g, c1.b, a1};
    GradientVertex v3 = {sx, sy + sh, 0.0f, 1.0f, sx, sy, sw, sh, sTL, 1.0f, sTR, sBR, 0.0f,
                         gradient.centerX, gradient.centerY, sBL, gradient.radiusX, gradient.radiusY,
                         c0.r, c0.g, c0.b, a0, c1.r, c1.g, c1.b, a1};

    _gradientVertices.push_back(v0);
    _gradientVertices.push_back(v1);
    _gradientVertices.push_back(v2);
    _gradientVertices.push_back(v3);

    _gradientIndices.push_back(base);
    _gradientIndices.push_back(base + 1);
    _gradientIndices.push_back(base + 2);
    _gradientIndices.push_back(base);
    _gradientIndices.push_back(base + 2);
    _gradientIndices.push_back(base + 3);
}

void MetalRenderer::PushClip(const Rect& rect) {
    // Track clip stats
    _currentStats.clipOperations++;
    int clipDepth = static_cast<int>(_clipStack.size()) + 1;
    if (clipDepth > _currentStats.maxClipDepth) _currentStats.maxClipDepth = clipDepth;

    // Flush pending geometry before changing clip
    FlushBatch();
    FlushSDFBatch();
    FlushGradientBatch();
    FlushTexturedBatch();

    // Transform the clip rect by current transform to get screen coordinates
    // This ensures the clip moves with scroll transforms and other parent transforms
    Rect transformedRect = ApplyCurrentTransform(rect);

    // Store the transformed clip rect
    _clipStack.push_back(transformedRect);

    // Calculate effective clip (intersection with current)
    if (_hasClip) {
        // Intersect with existing clip
        float x1 = std::max(_currentClip.x, transformedRect.x);
        float y1 = std::max(_currentClip.y, transformedRect.y);
        float x2 = std::min(_currentClip.x + _currentClip.width, transformedRect.x + transformedRect.width);
        float y2 = std::min(_currentClip.y + _currentClip.height, transformedRect.y + transformedRect.height);
        _currentClip = Rect(x1, y1, std::max(0.0f, x2 - x1), std::max(0.0f, y2 - y1));
    } else {
        _currentClip = transformedRect;
        _hasClip = true;
    }
}

void MetalRenderer::PopClip() {
    if (_clipStack.empty()) return;

    // Flush pending geometry before changing clip
    FlushBatch();
    FlushSDFBatch();
    FlushGradientBatch();
    FlushTexturedBatch();

    _clipStack.pop_back();

    // Recalculate effective clip from remaining stack
    if (_clipStack.empty()) {
        _hasClip = false;
    } else {
        // Rebuild by intersecting all clips in stack order (bottom → top).
        _hasClip = false;
        for (const Rect& r : _clipStack) {
            if (!_hasClip) {
                _currentClip = r;
                _hasClip = true;
            } else {
                float x1 = std::max(_currentClip.x, r.x);
                float y1 = std::max(_currentClip.y, r.y);
                float x2 = std::min(_currentClip.x + _currentClip.width, r.x + r.width);
                float y2 = std::min(_currentClip.y + _currentClip.height, r.y + r.height);
                _currentClip = Rect(x1, y1, std::max(0.0f, x2 - x1), std::max(0.0f, y2 - y1));
            }
        }
    }
}

void MetalRenderer::PushTransform(const Transform2D& transform, const Rect& elementRect) {
    _transformStack.push_back(_currentTransform);
    _transformOriginStack.push_back(_currentTransformOrigin);

    if (!transform.IsIdentity()) {
        // Build transform matrix using full element rect (position + size)
        // This correctly handles transform-origin in world coordinates
        Mat3 transformMatrix = transform.ToMatrix(elementRect);
        _currentTransform = _currentTransform * transformMatrix;

        // Track the transform origin in world coords (using actual origin, not center)
        _currentTransformOrigin = Point(
            elementRect.x + transform.originX * elementRect.width,
            elementRect.y + transform.originY * elementRect.height
        );
        _hasNonIdentityTransform = true;
    }
}

bool MetalRenderer::IsRectOutsideDrawArea(const Rect& localRect) const {
    // Same space PushClip stores `_currentClip` in, and the same logical
    // extent the viewport uses. Inside a compositing layer both already
    // describe the OFFSCREEN target (PushCompositingLayer resets the clip,
    // sets `_width`/`_height` to the layer and shifts the transform), so a
    // rect is tested against what that layer can actually hold. Rounded and
    // SDF clips are ignored: they only ever narrow the rect clip, so skipping
    // them can only keep a draw, never lose one.
    Rect s = ApplyCurrentTransform(localRect);
    float x1 = 0.0f, y1 = 0.0f;
    float x2 = static_cast<float>(_width), y2 = static_cast<float>(_height);
    if (_hasClip) {
        x1 = std::max(x1, _currentClip.x);
        y1 = std::max(y1, _currentClip.y);
        x2 = std::min(x2, _currentClip.x + _currentClip.width);
        y2 = std::min(y2, _currentClip.y + _currentClip.height);
    }
    return s.x + s.width <= x1 || s.x >= x2 || s.y + s.height <= y1 || s.y >= y2;
}

void MetalRenderer::PopTransform() {
    if (!_transformStack.empty()) {
        _currentTransform = _transformStack.back();
        _transformStack.pop_back();
    }
    if (!_transformOriginStack.empty()) {
        _currentTransformOrigin = _transformOriginStack.back();
        _transformOriginStack.pop_back();
    }
    // Check if we still have a non-identity transform
    _hasNonIdentityTransform = !(_currentTransform.m[0] == 1.0f && _currentTransform.m[4] == 1.0f &&
                                  _currentTransform.m[1] == 0.0f && _currentTransform.m[3] == 0.0f &&
                                  _currentTransform.m[6] == 0.0f && _currentTransform.m[7] == 0.0f);
}

void MetalRenderer::PushOpacity(float opacity) {
    _opacityStack.push_back(_currentOpacity);
    _currentOpacity *= std::clamp(opacity, 0.0f, 1.0f);
}

void MetalRenderer::PopOpacity() {
    if (!_opacityStack.empty()) {
        _currentOpacity = _opacityStack.back();
        _opacityStack.pop_back();
    }
}

float MetalRenderer::GetCurrentOpacity() const {
    return _currentOpacity;
}

// Compositing Layer (Group Opacity)

CompositingTextureSet* MetalRenderer::AcquireCompositingTextures(int pixelW, int pixelH) {
    // Round up to next multiple of 64 for better cache hit rate
    int alignedW = ((pixelW + 63) / 64) * 64;
    int alignedH = ((pixelH + 63) / 64) * 64;

    // Find an available entry that's big enough
    for (auto& entry : _compositingPool) {
        if (entry.idleFrames >= 0 && entry.width >= alignedW && entry.height >= alignedH) {
            entry.idleFrames = -1; // Mark in use
            entry.passes.Roll();
            return &entry;
        }
    }

    // Create new texture set
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;

    CompositingTextureSet newSet;
    newSet.width = alignedW;
    newSet.height = alignedH;
    newSet.idleFrames = -1;

    // MSAA color texture
    MTLTextureDescriptor* msaaDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                        width:alignedW
                                                                                       height:alignedH
                                                                                    mipmapped:NO];
    msaaDesc.textureType = _actualSampleCount > 1 ? MTLTextureType2DMultisample : MTLTextureType2D;
    msaaDesc.sampleCount = _actualSampleCount;
    msaaDesc.storageMode = MTLStorageModePrivate;
    msaaDesc.usage = MTLTextureUsageRenderTarget;
    newSet.msaaTexture = (__bridge_retained void*)[device newTextureWithDescriptor:msaaDesc];

    // Resolve texture (non-MSAA, ShaderRead + ShaderWrite + RenderTarget)
    // ShaderWrite needed for in-place separable blur compute passes
    MTLTextureDescriptor* resolveDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                           width:alignedW
                                                                                          height:alignedH
                                                                                       mipmapped:NO];
    resolveDesc.storageMode = MTLStorageModePrivate;
    resolveDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite | MTLTextureUsageRenderTarget;
    newSet.resolveTexture = (__bridge_retained void*)[device newTextureWithDescriptor:resolveDesc];

    // Stencil texture (MSAA)
    MTLTextureDescriptor* stencilDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatStencil8
                                                                                           width:alignedW
                                                                                          height:alignedH
                                                                                       mipmapped:NO];
    stencilDesc.textureType = _actualSampleCount > 1 ? MTLTextureType2DMultisample : MTLTextureType2D;
    stencilDesc.sampleCount = _actualSampleCount;
    stencilDesc.storageMode = MTLStorageModePrivate;
    stencilDesc.usage = MTLTextureUsageRenderTarget;
    newSet.stencilTexture = (__bridge_retained void*)[device newTextureWithDescriptor:stencilDesc];

    _compositingPool.push_back(newSet);
    return &_compositingPool.back();
}

void MetalRenderer::ReleaseCompositingTextures(CompositingTextureSet* set) {
    if (set) {
        set->idleFrames = 0; // Available for reuse
    }
}

void MetalRenderer::PurgeCompositingPool() {
    for (auto it = _compositingPool.begin(); it != _compositingPool.end(); ) {
        if (it->idleFrames >= 0) {
            it->idleFrames++;
            if (it->idleFrames > 3) {
                // Release GPU textures
                if (it->msaaTexture) CFRelease(it->msaaTexture);
                if (it->resolveTexture) CFRelease(it->resolveTexture);
                if (it->stencilTexture) CFRelease(it->stencilTexture);
                it = _compositingPool.erase(it);
                continue;
            }
        }
        ++it;
    }
}

/**
 * Copy the region of the PARENT target under `screenBounds` into a fresh
 * texture (#642; extracted from the backdrop-blur path it was written for).
 *
 * The parent target is multisampled, so this resolves it first and then blits
 * the region out. Both callers need exactly this and neither can read the
 * target directly mid-frame: backdrop blur blurs the result, a blended layer
 * blends onto it.
 *
 * Returns a RETAINED texture the caller must CFRelease, or nullptr. (The
 * header is included from plain C++, which is why every Metal object crosses
 * it as a void*.)
 */
void* MetalRenderer::CaptureBackdropRegion(void* parentMSAATexture, const Rect& screenBounds,
                                           int pixelW, int pixelH) {
    EndRenderEncoder();
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
    id<MTLCommandBuffer> commandBuffer = (__bridge id<MTLCommandBuffer>)_commandBuffer;
    id<MTLTexture> parentMSAA = (__bridge id<MTLTexture>)parentMSAATexture;
    if (!device || !commandBuffer || !parentMSAA || pixelW <= 0 || pixelH <= 0) return nullptr;

    int parentPixelW = static_cast<int>(parentMSAA.width);
    int parentPixelH = static_cast<int>(parentMSAA.height);

    MTLTextureDescriptor* bdDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                      width:pixelW
                                                                                     height:pixelH
                                                                                  mipmapped:NO];
    bdDesc.storageMode = MTLStorageModePrivate;
    bdDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite | MTLTextureUsageRenderTarget;
    id<MTLTexture> backdropTexture = [device newTextureWithDescriptor:bdDesc];
    if (!backdropTexture) return nullptr;

    // MSAA resolve requires matching dimensions, so resolve the whole parent.
    MTLTextureDescriptor* parentResolveDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                                 width:parentPixelW
                                                                                                height:parentPixelH
                                                                                             mipmapped:NO];
    parentResolveDesc.storageMode = MTLStorageModePrivate;
    parentResolveDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageRenderTarget;
    id<MTLTexture> parentResolveTexture = [device newTextureWithDescriptor:parentResolveDesc];
    if (!parentResolveTexture) return nullptr;
    EncodeResolve((__bridge void*)commandBuffer, (__bridge void*)parentMSAA, (__bridge void*)parentResolveTexture, false);
    {
        int srcX = static_cast<int>(std::max(0.0f, screenBounds.x * _scale));
        int srcY = static_cast<int>(std::max(0.0f, screenBounds.y * _scale));
        int copyW = std::min(pixelW, parentPixelW - srcX);
        int copyH = std::min(pixelH, parentPixelH - srcY);
        if (copyW > 0 && copyH > 0) {
            id<MTLBlitCommandEncoder> blit = [commandBuffer blitCommandEncoder];
            [blit copyFromTexture:parentResolveTexture
                      sourceSlice:0
                      sourceLevel:0
                     sourceOrigin:MTLOriginMake(srcX, srcY, 0)
                       sourceSize:MTLSizeMake(copyW, copyH, 1)
                        toTexture:backdropTexture
                 destinationSlice:0
                 destinationLevel:0
                destinationOrigin:MTLOriginMake(0, 0, 0)];
            [blit endEncoding];
        }
    }
    return (void*)CFBridgingRetain(backdropTexture);
}

void MetalRenderer::PushCompositingLayer(const CompositingLayerSpec& spec) {
    const float opacity = spec.opacity;
    const Rect& bounds = spec.bounds;
    const float blurRadius = spec.blurRadius;
    const float backdropBlurRadius = spec.backdropBlurRadius;
    const Rect& elementRect = spec.elementRect;
    const CornerRadii& cornerRadii = spec.cornerRadii;
    const bool backdropBlurFrozen = spec.backdropBlurFrozen;
    const void* cacheKey = spec.cacheKey;

    // Flush all pending batches before switching render targets
    FlushBatch();
    FlushSDFBatch();
    FlushGradientBatch();
    FlushTexturedBatch();
    // A layer that reads its backdrop reads the current target. One nothing
    // has been drawn into yet (a pooled layer target) still holds what its
    // last user left, so its clear has to land first.
    const bool readsBackdrop = spec.blendMode != 0 || (backdropBlurRadius > 0.0f && _separableBlurComputePipeline);
    if (readsBackdrop && !_frameCleared) AcquireRenderEncoder();
    EndRenderEncoder();

    // Compute screen-space bounds
    Rect screenBounds = ApplyCurrentTransform(bounds);
    // Add safety padding for anti-aliasing. NOT for a masked layer (#638): the
    // mask is mapped across these bounds, so padding them would stretch the
    // coverage off its geometry by the pad on every side. A masked layer's
    // bounds are its element rect exactly, and the caller's coverage covers
    // exactly that.
    if (!spec.maskTexture) {
        screenBounds.x -= 4;
        screenBounds.y -= 4;
        screenBounds.width += 8;
        screenBounds.height += 8;
    }
    // What the caller's mask covers, before any clamping below.
    const Rect unclampedBounds = screenBounds;

    // Clamp to viewport
    float vpW = static_cast<float>(_width);
    float vpH = static_cast<float>(_height);
    float x1 = std::max(0.0f, screenBounds.x);
    float y1 = std::max(0.0f, screenBounds.y);
    float x2 = std::min(vpW, screenBounds.x + screenBounds.width);
    float y2 = std::min(vpH, screenBounds.y + screenBounds.height);

    // If active clip, intersect with it
    if (_hasClip) {
        x1 = std::max(x1, _currentClip.x);
        y1 = std::max(y1, _currentClip.y);
        x2 = std::min(x2, _currentClip.x + _currentClip.width);
        y2 = std::min(y2, _currentClip.y + _currentClip.height);
    }

    screenBounds = Rect(x1, y1, std::max(0.0f, x2 - x1), std::max(0.0f, y2 - y1));

    CompositingLayerState state;
    state.screenBounds = screenBounds;
    state.maskBounds = unclampedBounds;
    state.savedOpacity = _currentOpacity;
    state.elementOpacity = std::clamp(opacity, 0.0f, 1.0f);
    state.blurRadius = blurRadius;
    state.backdropBlurRadius = backdropBlurRadius;
    state.backdropBlurFrozen = backdropBlurFrozen;
    state.maskTexture = spec.maskTexture;

    // Degenerate bounds — fall back to simple opacity
    if (screenBounds.width <= 0 || screenBounds.height <= 0) {
        state.degenerate = true;
        _compositingStack.push_back(state);
        PushOpacity(opacity);
        return;
    }

    // Acquire offscreen textures
    int pixelW = static_cast<int>(std::ceil(screenBounds.width * _scale));
    int pixelH = static_cast<int>(std::ceil(screenBounds.height * _scale));
    CompositingTextureSet* textureSet = AcquireCompositingTextures(pixelW, pixelH);

    // Save all state
    state.textureSet = textureSet;
    state.savedMSAATexture = _msaaTexture;
    state.savedStencilTexture = _stencilTexture;
    state.savedWidth = _width;
    state.savedHeight = _height;
    state.savedFrameCleared = _frameCleared;
    state.savedResolveTexture = _currentResolveTexture;
    state.savedClearTransparent = _clearTransparent;
    state.savedCurrentClip = _currentClip;
    state.savedHasClip = _hasClip;
    state.savedClipStack = _clipStack;
    state.savedStencilRefValue = _stencilRefValue;
    state.savedRoundedClipStack = _roundedClipStack;
    state.savedSdfClipStack = _sdfClipStack;
    state.savedTransform = _currentTransform;

    // Redirect rendering to offscreen textures
    _msaaTexture = textureSet->msaaTexture;
    _stencilTexture = textureSet->stencilTexture;

    // Set logical dimensions to offscreen size
    _width = static_cast<int>(std::ceil(screenBounds.width));
    _height = static_cast<int>(std::ceil(screenBounds.height));

    // First flush will clear to transparent
    _frameCleared = false;

    // Reset clip state for offscreen target
    _hasClip = false;
    _currentClip = Rect();
    _clipStack.clear();
    _stencilRefValue = 0;
    _roundedClipStack.clear();
    _sdfClipStack.clear();

    // Apply transform offset: shift coordinates so screenBounds.origin maps to (0,0)
    _currentTransform = Mat3::Translate(-screenBounds.x, -screenBounds.y) * _currentTransform;

    // Children render at full opacity within the compositing layer
    _currentOpacity = 1.0f;

    // Blend mode (#642): the backdrop has to be read HERE - before the layer's
    // own content is drawn over it - and it is the same region capture backdrop
    // blur needs, so it goes through the same helper. Released at pop.
    if (spec.blendMode != 0) {
        state.blendMode = spec.blendMode;
        state.backdropTexture = CaptureBackdropRegion(state.savedMSAATexture, screenBounds, pixelW, pixelH);
        if (!state.backdropTexture) state.blendMode = 0;   // no backdrop, no blend
    }

    // The offscreen MSAA texture starts undefined (private storage), so the
    // layer's first pass clears it to transparent: the first flush's load
    // action, or PopCompositingLayer's resolve when nothing was drawn.
    _currentResolveTexture = textureSet->resolveTexture;
    _clearTransparent = true;
    _frameCleared = false;

    // Backdrop blur: capture what's behind, blur it, and draw it as the backdrop
    if (backdropBlurRadius > 0.0f && _separableBlurComputePipeline) {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;

        int backdropPixelW = pixelW;
        int backdropPixelH = pixelH;

        // Check frozen backdrop cache
        id<MTLTexture> backdropTexture = nil;
        bool usedCache = false;

        if (backdropBlurFrozen && cacheKey) {
            auto it = _frozenBackdropCache.find(cacheKey);
            if (it != _frozenBackdropCache.end() &&
                it->second.width == backdropPixelW &&
                it->second.height == backdropPixelH) {
                // Cache hit — reuse the blurred texture
                backdropTexture = (__bridge id<MTLTexture>)it->second.texture;
                usedCache = true;
            }
        }

        if (!usedCache) {
            backdropTexture = (__bridge_transfer id<MTLTexture>)
                CaptureBackdropRegion(state.savedMSAATexture, screenBounds, backdropPixelW, backdropPixelH);

            // Blur the backdrop
            float bdSigma = backdropBlurRadius / 3.0f;
            int bdKernelRadius = std::min(128, static_cast<int>(std::ceil(bdSigma * 3.0f)));
            ApplySeparableBlur((__bridge void*)backdropTexture, backdropPixelW, backdropPixelH, bdSigma, bdKernelRadius);

            // Cache the blurred texture if frozen
            if (backdropBlurFrozen && cacheKey) {
                // Release old cached texture if any
                auto it = _frozenBackdropCache.find(cacheKey);
                if (it != _frozenBackdropCache.end()) {
                    CFRelease(it->second.texture);
                }
                // Retain and cache (ARC bridge retain)
                _frozenBackdropCache[cacheKey] = { (void*)CFBridgingRetain(backdropTexture), backdropPixelW, backdropPixelH };
            }
        }

        // Draw blurred backdrop into the offscreen target, clipped to the element's rect.
        {
            float maxRadius = cornerRadii.MaxRadius();
            Rect clipRect = ApplyCurrentTransform(elementRect);
            Mat3 savedTx = _currentTransform;
            _currentTransform = Mat3::Identity();

            if (elementRect.width > 0) {
                PushRoundedClip(clipRect, maxRadius);
            }

            Rect backdropRect(0, 0,
                              static_cast<float>(std::ceil(screenBounds.width)),
                              static_cast<float>(std::ceil(screenBounds.height)));
            DrawTexturedQuad(backdropRect, (__bridge void*)backdropTexture, Color::White());

            if (elementRect.width > 0) {
                PopRoundedClip();
            }

            _currentTransform = savedTx;
        }
    }

    _compositingStack.push_back(state);
}

void MetalRenderer::ApplySeparableBlur(void* texture, int texWidth, int texHeight,
                                       float sigma, int kernelRadius) {
    EndRenderEncoder();
    if (!_separableBlurComputePipeline || !texture || sigma <= 0 || kernelRadius <= 0) return;

    id<MTLCommandBuffer> commandBuffer = (__bridge id<MTLCommandBuffer>)_commandBuffer;
    id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_separableBlurComputePipeline;
    id<MTLTexture> srcTexture = (__bridge id<MTLTexture>)texture;
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;

    // Create intermediate texture for two-pass blur
    MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                    width:texWidth
                                                                                   height:texHeight
                                                                                mipmapped:NO];
    desc.storageMode = MTLStorageModePrivate;
    desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
    id<MTLTexture> intermediateTexture = [device newTextureWithDescriptor:desc];

    struct SeparableBlurParams {
        int direction;
        float sigma;
        int kernelRadius;
        int originX, originY;
        int regionW, regionH;
        int wrap;   // the shader's struct; 0 = clamp (aggregate init zeroes it)
    };

    MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
    MTLSize gridSize = MTLSizeMake(texWidth, texHeight, 1);

    // Pass 1: Horizontal blur (src → intermediate)
    {
        SeparableBlurParams params = { 0, sigma, kernelRadius, 0, 0, 0, 0 };
        MetalComputePass pass(commandBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline(pipeline);
        [encoder setTexture:srcTexture atIndex:0];
        [encoder setTexture:intermediateTexture atIndex:1];
        pass.Bytes(&params, sizeof(params), 0);
        pass.DispatchThreads(gridSize, threadGroupSize);
        [encoder endEncoding];
    }

    // Pass 2: Vertical blur (intermediate → src)
    {
        SeparableBlurParams params = { 1, sigma, kernelRadius, 0, 0, 0, 0 };
        MetalComputePass pass(commandBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline(pipeline);
        [encoder setTexture:intermediateTexture atIndex:0];
        [encoder setTexture:srcTexture atIndex:1];
        pass.Bytes(&params, sizeof(params), 0);
        pass.DispatchThreads(gridSize, threadGroupSize);
        [encoder endEncoding];
    }
}

void MetalRenderer::PopCompositingLayer() {
    if (_compositingStack.empty()) return;

    CompositingLayerState state = std::move(_compositingStack.back());
    _compositingStack.pop_back();


    if (state.degenerate) {
        PopOpacity();
        return;
    }

    // Flush all batches rendered to the offscreen target
    FlushBatch();
    FlushSDFBatch();
    FlushGradientBatch();
    FlushTexturedBatch();

    // Resolve MSAA on the offscreen target
    id<MTLCommandBuffer> commandBuffer = (__bridge id<MTLCommandBuffer>)_commandBuffer;
    id<MTLTexture> offscreenMSAA = (__bridge id<MTLTexture>)_msaaTexture;
    id<MTLTexture> resolveTexture = (__bridge id<MTLTexture>)state.textureSet->resolveTexture;

    if (!_frameCleared) AcquireRenderEncoder();   // nothing drawn: the clear is the content
    EncodeResolve((__bridge void*)commandBuffer, (__bridge void*)offscreenMSAA, (__bridge void*)resolveTexture, false);

    // Apply content blur if requested
    if (state.blurRadius > 0.0f) {
        float sigma = state.blurRadius / 3.0f;
        int kernelRadius = std::min(128, static_cast<int>(std::ceil(sigma * 3.0f)));
        int pixelW = static_cast<int>(resolveTexture.width);
        int pixelH = static_cast<int>(resolveTexture.height);
        ApplySeparableBlur(state.textureSet->resolveTexture, pixelW, pixelH, sigma, kernelRadius);
    }

    // Layer mask (#638): scale the layer's alpha by the mask's LUMINANCE.
    //
    // The kernel is the SAME one `ApplyMask` runs, which is the same one the
    // Frame raster's mask compositing uses (#637 P6a) - board and raster cannot
    // drift. It is encoded here rather than through `ApplyMask` because that
    // method commits its own command buffer and waits: mid-frame that would
    // read `resolveTexture` before this frame's resolve pass has run, and stall
    // the GPU. Encoding onto `_commandBuffer` keeps the ordering for free.
    //
    // CONTRACT: the mask texture covers the layer's SCREEN BOUNDS. The pooled
    // textures are rounded up to a multiple of 64, so the content occupies only
    // the logical top-left region; dispatching over the LOGICAL size maps the
    // mask across exactly that region, which is what `drawRect` then lands on
    // screenBounds. The padding is cleared first, because the pool hands back
    // dirty textures and `drawRect` samples past the content on purpose.
    const int logicalPixelW = static_cast<int>(std::ceil(state.screenBounds.width) * _scale);
    const int logicalPixelH = static_cast<int>(std::ceil(state.screenBounds.height) * _scale);
    void* composited = state.textureSet->resolveTexture;
    CompositingTextureSet* maskedSet = nullptr;
    if (state.maskTexture && _maskComputePipeline && logicalPixelW > 0 && logicalPixelH > 0) {
        maskedSet = AcquireCompositingTextures(logicalPixelW, logicalPixelH);
        id<MTLTexture> maskedOut = maskedSet ? (__bridge id<MTLTexture>)maskedSet->resolveTexture : nil;
        if (maskedOut) {
            {
                MTLRenderPassDescriptor* clearPass = [MTLRenderPassDescriptor renderPassDescriptor];
                clearPass.colorAttachments[0].texture = maskedOut;
                clearPass.colorAttachments[0].loadAction = MTLLoadActionClear;
                clearPass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0);
                clearPass.colorAttachments[0].storeAction = MTLStoreActionStore;
                id<MTLRenderCommandEncoder> clearEncoder = [commandBuffer renderCommandEncoderWithDescriptor:clearPass];
                [clearEncoder endEncoding];
            }
            struct MaskParams { int width; int height; int invert; float u0, v0, uScale, vScale; };
            MaskParams params;
            params.width = logicalPixelW;
            params.height = logicalPixelH;
            params.invert = 0;   // inversion lives in the coverage, not here
            // Map the mask across the UNCLAMPED rect it was built for. When the
            // layer was clamped, the dispatch covers only part of that rect, so
            // the UV starts partway in and steps at the same world rate.
            const Rect& mb = state.maskBounds;
            const float mbW = mb.width > 0.0f ? mb.width : 1.0f;
            const float mbH = mb.height > 0.0f ? mb.height : 1.0f;
            params.u0 = (state.screenBounds.x - mb.x) / mbW;
            params.v0 = (state.screenBounds.y - mb.y) / mbH;
            params.uScale = state.screenBounds.width / mbW;
            params.vScale = state.screenBounds.height / mbH;

            MetalComputePass maskPass(commandBuffer, *_kernels);
            id<MTLComputeCommandEncoder> maskEncoder = maskPass.encoder;
            maskPass.Pipeline((__bridge id<MTLComputePipelineState>)_maskComputePipeline);
            [maskEncoder setTexture:resolveTexture atIndex:0];
            [maskEncoder setTexture:(__bridge id<MTLTexture>)state.maskTexture atIndex:1];
            [maskEncoder setTexture:maskedOut atIndex:2];
            maskPass.Bytes(&params, sizeof(params), 0);
            MTLSize tg = MTLSizeMake(16, 16, 1);
            MTLSize groups = MTLSizeMake((logicalPixelW + 15) / 16, (logicalPixelH + 15) / 16, 1);
            maskPass.Dispatch(groups, tg);
            [maskEncoder endEncoding];

            composited = maskedSet->resolveTexture;
        } else if (maskedSet) {
            ReleaseCompositingTextures(maskedSet);
            maskedSet = nullptr;
        }
    }

    // Restore all saved state
    _msaaTexture = state.savedMSAATexture;
    _stencilTexture = state.savedStencilTexture;
    _width = state.savedWidth;
    _height = state.savedHeight;
    _frameCleared = state.savedFrameCleared;
    _currentResolveTexture = state.savedResolveTexture;
    _clearTransparent = state.savedClearTransparent;
    _currentClip = state.savedCurrentClip;
    _hasClip = state.savedHasClip;
    _clipStack = state.savedClipStack;
    _stencilRefValue = state.savedStencilRefValue;
    _roundedClipStack = state.savedRoundedClipStack;
    _sdfClipStack = state.savedSdfClipStack;
    _currentTransform = state.savedTransform;
    _currentOpacity = state.savedOpacity;

    // Composite the resolved texture back at the group opacity.
    // DrawTexturedQuad applies _currentTransform and multiplies tint.a by _currentOpacity.
    // screenBounds is already in screen coordinates, so we temporarily use identity transform.
    // _currentOpacity (parent opacity) is already restored, and DrawTexturedQuad will multiply
    // tint.a by it — so we pass elementOpacity as tint.a to get: elementOpacity * parentOpacity.
    Mat3 savedTransform = _currentTransform;
    _currentTransform = Mat3::Identity();

    // The compositing texture may be larger than the content area due to 64-pixel
    // alignment in AcquireCompositingTextures. With the explicit viewport set on
    // render encoders, content occupies only the logical portion of the texture.
    // Expand the draw rect so UV (0,0)-(1,1) maps the content area to screenBounds
    // and the transparent padding extends beyond (harmlessly, under the parent clip).
    id<MTLTexture> resolveTex = (__bridge id<MTLTexture>)composited;
    float logicalW = std::ceil(state.screenBounds.width) * _scale;
    float logicalH = std::ceil(state.screenBounds.height) * _scale;
    float texW = static_cast<float>(resolveTex.width);
    float texH = static_cast<float>(resolveTex.height);
    Rect drawRect = state.screenBounds;
    if (logicalW > 0 && texW > logicalW) {
        drawRect.width *= texW / logicalW;
    }
    if (logicalH > 0 && texH > logicalH) {
        drawRect.height *= texH / logicalH;
    }

    // Blend mode (#642): the layer composites against the backdrop captured at
    // push, through the SAME kernel `BlendTextures` runs - encoded onto THIS
    // frame's command buffer rather than through that method, for the reason
    // the mask above gives (its own buffer would read the resolve before this
    // frame's resolve pass has run). The result already contains the backdrop,
    // so it REPLACES the region instead of compositing onto it.
    CompositingTextureSet* blendedSet = nullptr;
    if (state.blendMode != 0 && state.backdropTexture && _blendComputePipeline
        && logicalPixelW > 0 && logicalPixelH > 0) {
        blendedSet = AcquireCompositingTextures(logicalPixelW, logicalPixelH);
        id<MTLTexture> blendedOut = blendedSet ? (__bridge id<MTLTexture>)blendedSet->resolveTexture : nil;
        if (blendedOut) {
            struct BlendParams { int blendMode; float opacity; int width; int height; };
            BlendParams bp;
            bp.blendMode = state.blendMode;
            // The group opacity rides the BLEND, not the draw: a translucent
            // multiply has to fade toward the backdrop, not toward nothing.
            bp.opacity = std::max(0.0f, std::min(1.0f, state.elementOpacity));
            bp.width = logicalPixelW;
            bp.height = logicalPixelH;
            MetalComputePass blendPass(commandBuffer, *_kernels);
            id<MTLComputeCommandEncoder> blendEncoder = blendPass.encoder;
            blendPass.Pipeline((__bridge id<MTLComputePipelineState>)_blendComputePipeline);
            [blendEncoder setTexture:(__bridge id<MTLTexture>)state.backdropTexture atIndex:0];
            [blendEncoder setTexture:(__bridge id<MTLTexture>)composited atIndex:1];
            [blendEncoder setTexture:blendedOut atIndex:2];
            blendPass.Bytes(&bp, sizeof(bp), 0);
            MTLSize btg = MTLSizeMake(16, 16, 1);
            MTLSize bgroups = MTLSizeMake((logicalPixelW + 15) / 16, (logicalPixelH + 15) / 16, 1);
            blendPass.Dispatch(bgroups, btg);
            [blendEncoder endEncoding];

            // Only what the kernel wrote, onto only the layer's bounds. The
            // set is the pool's first idle one big enough, so it can be bigger
            // than the layer's own, which `drawRect` is sized for: mapped by
            // that, the quad sampled past the result into texels an earlier
            // layer left (28 Oct 2026, ui-blend-mode). And its padding is never
            // cleared, so REPLACE must not reach past the bounds either.
            FlushTexturedBatch();
            _texturedReplace = true;
            DrawTexturedQuadUV(state.screenBounds, 0.0f, 0.0f,
                               logicalPixelW / static_cast<float>(blendedOut.width),
                               logicalPixelH / static_cast<float>(blendedOut.height),
                               blendedSet->resolveTexture, Color(1, 1, 1, 1));
            FlushTexturedBatch();
            _texturedReplace = false;
        } else if (blendedSet) {
            ReleaseCompositingTextures(blendedSet);
            blendedSet = nullptr;
        }
    }
    if (!blendedSet) {
        DrawTexturedQuad(drawRect, composited,
                         Color(1, 1, 1, state.elementOpacity));
    }

    _currentTransform = savedTransform;

    // Release the texture set(s) back to the pool. The masked output is drawn
    // above but the textured batch only holds the pointer until it flushes, and
    // the pool hands an idle set straight back out within the same frame - so
    // flush before letting it go.
    if (maskedSet) {
        FlushTexturedBatch();
        ReleaseCompositingTextures(maskedSet);
    }
    if (blendedSet) ReleaseCompositingTextures(blendedSet);
    if (state.backdropTexture) CFRelease(state.backdropTexture);
    ReleaseCompositingTextures(state.textureSet);
}

void MetalRenderer::InvalidateFrozenBackdrop(const void* cacheKey) {
    if (!cacheKey) return;
    auto it = _frozenBackdropCache.find(cacheKey);
    if (it != _frozenBackdropCache.end()) {
        if (it->second.texture) CFRelease(it->second.texture);
        _frozenBackdropCache.erase(it);
    }
}

void MetalRenderer::DrawTexturedQuad(const Rect& rect, void* texture, const Color& tint, bool luminanceAsAlpha, TextureFilter filter) {
    DrawTexturedQuadUV(rect, 0.0f, 0.0f, 1.0f, 1.0f, texture, tint, luminanceAsAlpha, filter);
}

void MetalRenderer::DrawTexturedQuadUV(const Rect& rect, float u0, float v0, float u1, float v1, void* texture,
                                       const Color& tint, bool luminanceAsAlpha, TextureFilter filter) {
    if (!texture || !_texturedPipelineState || !_frameTarget || !_commandBuffer || !_msaaTexture) {
        return;
    }

    RecordDebugDraw(rect, BatchType::Textured);
    _currentStats.verticesTextured += 4;
    _currentStats.totalVertices += 4;
    _currentStats.totalIndices += 6;

    // Flush other batch types to preserve z-order
    FlushBatch();
    FlushSDFBatch();
    FlushGradientBatch();

    // Accumulate into textured batch
    AddTexturedQuadUV(rect, u0, v0, u1, v1, texture, tint, luminanceAsAlpha, filter);
}

// The bitmap every still-image decoder draws into. Tagged sRGB, the app's
// working space and what the PNG encoder writes, so drawing an sRGB or
// untagged image into it copies the pixel values unchanged, and an image with
// another profile (Display P3, Adobe RGB) is converted to sRGB once, on
// import. It was NSCalibratedRGBColorSpace (Generic RGB): AppKit converted
// sRGB -> Generic RGB on every load, so each save and reopen of a painted
// canvas came back darker and more saturated, compounding (8 Oct 2026).
static NSBitmapImageRep* NewSRGBDecodeBitmap(NSInteger width, NSInteger height) {
    NSBitmapImageRep* rep = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL
        pixelsWide:width
        pixelsHigh:height
        bitsPerSample:8
        samplesPerPixel:4
        hasAlpha:YES
        isPlanar:NO
        colorSpaceName:NSCalibratedRGBColorSpace
        bytesPerRow:0
        bitsPerPixel:0];
    return [rep bitmapImageRepByRetaggingWithColorSpace:[NSColorSpace sRGBColorSpace]];
}

void* MetalRenderer::LoadImageFromFile(const std::string& path) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        if (!device) return nullptr;

        NSString* nsPath = [NSString stringWithUTF8String:path.c_str()];
        NSImage* image = [[NSImage alloc] initWithContentsOfFile:nsPath];
        if (!image) {
            NSLog(@"Failed to load image from path: %@", nsPath);
            return nullptr;
        }

        // Get actual pixel dimensions (not points — [image size] is DPI-dependent)
        NSBitmapImageRep* sourceRep = nil;
        for (NSImageRep* rep in [image representations]) {
            if ([rep isKindOfClass:[NSBitmapImageRep class]]) {
                sourceRep = (NSBitmapImageRep*)rep;
                break;
            }
        }
        NSSize imageSize;
        if (sourceRep) {
            imageSize = NSMakeSize([sourceRep pixelsWide], [sourceRep pixelsHigh]);
        } else {
            imageSize = [image size];
        }
        if (imageSize.width <= 0 || imageSize.height <= 0) {
            return nullptr;
        }

        // Create a bitmap representation
        NSBitmapImageRep* bitmap = NewSRGBDecodeBitmap((NSInteger)imageSize.width, (NSInteger)imageSize.height);

        // Draw the image into the bitmap
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
        [image drawInRect:NSMakeRect(0, 0, imageSize.width, imageSize.height)
                 fromRect:NSZeroRect
                operation:NSCompositingOperationCopy
                 fraction:1.0];
        [NSGraphicsContext restoreGraphicsState];

        // Create Metal texture with mipmaps for better quality when scaled down
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
            width:(NSUInteger)imageSize.width
            height:(NSUInteger)imageSize.height
            mipmapped:YES];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;  // Write needed for mipmap generation

        id<MTLTexture> texture = [device newTextureWithDescriptor:desc];
        if (!texture) {
            return nullptr;
        }

        // Upload pixel data to base mipmap level
        MTLRegion region = MTLRegionMake2D(0, 0, (NSUInteger)imageSize.width, (NSUInteger)imageSize.height);
        [texture replaceRegion:region
                   mipmapLevel:0
                     withBytes:[bitmap bitmapData]
                   bytesPerRow:[bitmap bytesPerRow]];

        // Generate mipmaps for better quality when scaled down
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (commandQueue) {
            id<MTLCommandBuffer> commandBuffer = [commandQueue commandBuffer];
            id<MTLBlitCommandEncoder> blitEncoder = [commandBuffer blitCommandEncoder];
            GenerateMipmaps(blitEncoder, texture);
            [blitEncoder endEncoding];
            [commandBuffer commit];
            [commandBuffer waitUntilCompleted];
        }

        return (__bridge_retained void*)texture;
    }
}

void* MetalRenderer::LoadImageFromData(const uint8_t* data, size_t length) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        if (!device || !data || length == 0) return nullptr;

        NSData* nsData = [NSData dataWithBytes:data length:length];
        NSImage* image = [[NSImage alloc] initWithData:nsData];
        if (!image) {
            NSLog(@"Failed to load image from data");
            return nullptr;
        }

        // Get actual pixel dimensions (not points — [image size] is DPI-dependent)
        NSBitmapImageRep* sourceRep = nil;
        for (NSImageRep* rep in [image representations]) {
            if ([rep isKindOfClass:[NSBitmapImageRep class]]) {
                sourceRep = (NSBitmapImageRep*)rep;
                break;
            }
        }
        NSSize imageSize;
        if (sourceRep) {
            imageSize = NSMakeSize([sourceRep pixelsWide], [sourceRep pixelsHigh]);
        } else {
            imageSize = [image size];
        }
        if (imageSize.width <= 0 || imageSize.height <= 0) {
            return nullptr;
        }

        // Create a bitmap representation
        NSBitmapImageRep* bitmap = NewSRGBDecodeBitmap((NSInteger)imageSize.width, (NSInteger)imageSize.height);

        // Draw the image into the bitmap
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
        [image drawInRect:NSMakeRect(0, 0, imageSize.width, imageSize.height)
                 fromRect:NSZeroRect
                operation:NSCompositingOperationCopy
                 fraction:1.0];
        [NSGraphicsContext restoreGraphicsState];

        // Create Metal texture with mipmaps for better quality when scaled down
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
            width:(NSUInteger)imageSize.width
            height:(NSUInteger)imageSize.height
            mipmapped:YES];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;  // Write needed for mipmap generation

        id<MTLTexture> texture = [device newTextureWithDescriptor:desc];
        if (!texture) {
            return nullptr;
        }

        // Upload pixel data to base mipmap level
        MTLRegion region = MTLRegionMake2D(0, 0, (NSUInteger)imageSize.width, (NSUInteger)imageSize.height);
        [texture replaceRegion:region
                   mipmapLevel:0
                     withBytes:[bitmap bitmapData]
                   bytesPerRow:[bitmap bytesPerRow]];

        // Generate mipmaps for better quality when scaled down
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (commandQueue) {
            id<MTLCommandBuffer> commandBuffer = [commandQueue commandBuffer];
            id<MTLBlitCommandEncoder> blitEncoder = [commandBuffer blitCommandEncoder];
            GenerateMipmaps(blitEncoder, texture);
            [blitEncoder endEncoding];
            [commandBuffer commit];
            [commandBuffer waitUntilCompleted];
        }

        return (__bridge_retained void*)texture;
    }
}

void MetalRenderer::ReleaseTexture(void* texture) {
    if (texture) {
        CFRelease(texture);
    }
}

Size MetalRenderer::GetTextureSize(void* texture) {
    if (!texture) return Size();

    id<MTLTexture> mtlTexture = (__bridge id<MTLTexture>)texture;
    return Size(static_cast<float>(mtlTexture.width), static_cast<float>(mtlTexture.height));
}

// Async image decode/upload (thread-safe decode, main-thread upload)

DecodedImage MetalRenderer::DecodeImageFromFile(const std::string& path) {
    @autoreleasepool {
        DecodedImage result;

        NSString* nsPath = [NSString stringWithUTF8String:path.c_str()];
        NSImage* image = [[NSImage alloc] initWithContentsOfFile:nsPath];
        if (!image) return result;

        // Get actual pixel dimensions (not points — [image size] is DPI-dependent)
        NSBitmapImageRep* sourceRep = nil;
        for (NSImageRep* rep in [image representations]) {
            if ([rep isKindOfClass:[NSBitmapImageRep class]]) {
                sourceRep = (NSBitmapImageRep*)rep;
                break;
            }
        }
        NSSize imageSize;
        if (sourceRep) {
            imageSize = NSMakeSize([sourceRep pixelsWide], [sourceRep pixelsHigh]);
        } else {
            imageSize = [image size];
        }
        if (imageSize.width <= 0 || imageSize.height <= 0) return result;

        result.width = (int)imageSize.width;
        result.height = (int)imageSize.height;

        NSBitmapImageRep* bitmap = NewSRGBDecodeBitmap((NSInteger)result.width, (NSInteger)result.height);

        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
        [image drawInRect:NSMakeRect(0, 0, imageSize.width, imageSize.height)
                 fromRect:NSZeroRect
                operation:NSCompositingOperationCopy
                 fraction:1.0];
        [NSGraphicsContext restoreGraphicsState];

        size_t rowBytes = [bitmap bytesPerRow];
        size_t totalBytes = rowBytes * result.height;
        result.pixels.resize(totalBytes);
        memcpy(result.pixels.data(), [bitmap bitmapData], totalBytes);

        return result;
    }
}

DecodedImage MetalRenderer::DecodeImageFromData(const uint8_t* data, size_t length) {
    @autoreleasepool {
        DecodedImage result;
        if (!data || length == 0) return result;

        NSData* nsData = [NSData dataWithBytes:data length:length];
        NSImage* image = [[NSImage alloc] initWithData:nsData];
        if (!image) return result;

        // Get actual pixel dimensions (not points — [image size] is DPI-dependent)
        NSBitmapImageRep* sourceRep = nil;
        for (NSImageRep* rep in [image representations]) {
            if ([rep isKindOfClass:[NSBitmapImageRep class]]) {
                sourceRep = (NSBitmapImageRep*)rep;
                break;
            }
        }
        NSSize imageSize;
        if (sourceRep) {
            imageSize = NSMakeSize([sourceRep pixelsWide], [sourceRep pixelsHigh]);
        } else {
            imageSize = [image size];
        }
        if (imageSize.width <= 0 || imageSize.height <= 0) return result;

        result.width = (int)imageSize.width;
        result.height = (int)imageSize.height;

        NSBitmapImageRep* bitmap = NewSRGBDecodeBitmap((NSInteger)result.width, (NSInteger)result.height);

        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
        [image drawInRect:NSMakeRect(0, 0, imageSize.width, imageSize.height)
                 fromRect:NSZeroRect
                operation:NSCompositingOperationCopy
                 fraction:1.0];
        [NSGraphicsContext restoreGraphicsState];

        size_t rowBytes = [bitmap bytesPerRow];
        size_t totalBytes = rowBytes * result.height;
        result.pixels.resize(totalBytes);
        memcpy(result.pixels.data(), [bitmap bitmapData], totalBytes);

        return result;
    }
}

// Per-frame display delay from ImageIO frame properties. GIF / APNG / WebP
// each carry it in their own dictionary; prefer the unclamped value.
// Browsers treat <= 10ms as "no real delay" and substitute 100ms — match
// that so ancient GIFs don't collapse to a single flash.
static double AnimatedFrameDelayMs(CGImageSourceRef source, size_t index) {
    double seconds = 0.0;
    CFDictionaryRef props = CGImageSourceCopyPropertiesAtIndex(source, index, nullptr);
    if (props) {
        CFStringRef dictKeys[] = { kCGImagePropertyGIFDictionary, kCGImagePropertyPNGDictionary, kCGImagePropertyWebPDictionary };
        CFStringRef unclampedKeys[] = { kCGImagePropertyGIFUnclampedDelayTime, kCGImagePropertyAPNGUnclampedDelayTime, kCGImagePropertyWebPUnclampedDelayTime };
        CFStringRef clampedKeys[] = { kCGImagePropertyGIFDelayTime, kCGImagePropertyAPNGDelayTime, kCGImagePropertyWebPDelayTime };
        for (int k = 0; k < 3 && seconds <= 0.0; k++) {
            CFDictionaryRef sub = (CFDictionaryRef)CFDictionaryGetValue(props, dictKeys[k]);
            if (!sub) continue;
            CFNumberRef num = (CFNumberRef)CFDictionaryGetValue(sub, unclampedKeys[k]);
            if (!num) num = (CFNumberRef)CFDictionaryGetValue(sub, clampedKeys[k]);
            if (num) CFNumberGetValue(num, kCFNumberDoubleType, &seconds);
        }
        CFRelease(props);
    }
    double ms = seconds * 1000.0;
    return ms <= 10.0 ? 100.0 : ms;
}

std::vector<AnimatedImageFrame> MetalRenderer::DecodeAnimatedImageFrames(const uint8_t* data, size_t length, int maxFrames) {
    @autoreleasepool {
        std::vector<AnimatedImageFrame> frames;
        if (!data || length == 0 || maxFrames <= 0) return frames;

        CFDataRef cfData = CFDataCreate(kCFAllocatorDefault, data, (CFIndex)length);
        if (!cfData) return frames;
        CGImageSourceRef source = CGImageSourceCreateWithData(cfData, nullptr);
        CFRelease(cfData);
        if (!source) return frames;

        size_t count = CGImageSourceGetCount(source);
        size_t take = count < (size_t)maxFrames ? count : (size_t)maxFrames;
        CGColorSpaceRef colorSpace = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        for (size_t i = 0; i < take; i++) {
            CGImageRef cg = CGImageSourceCreateImageAtIndex(source, i, nullptr);
            if (!cg) continue;
            const int w = (int)CGImageGetWidth(cg);
            const int h = (int)CGImageGetHeight(cg);
            if (w <= 0 || h <= 0) { CGImageRelease(cg); continue; }

            AnimatedImageFrame frame;
            frame.image.width = w;
            frame.image.height = h;
            frame.image.pixels.resize((size_t)w * h * 4);
            // Tightly-packed premultiplied RGBA8 — the layout UploadTexture
            // expects (it derives bytesPerRow as pixels.size() / height).
            CGContextRef ctx = CGBitmapContextCreate(
                frame.image.pixels.data(), w, h, 8, (size_t)w * 4, colorSpace,
                kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
            if (ctx) {
                CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), cg);
                CGContextRelease(ctx);
                frame.delayMs = AnimatedFrameDelayMs(source, i);
                frames.push_back(std::move(frame));
            }
            CGImageRelease(cg);
        }
        if (colorSpace) CGColorSpaceRelease(colorSpace);
        CFRelease(source);
        return frames;
    }
}

void* MetalRenderer::UploadTexture(const DecodedImage& image) {
    @autoreleasepool {
        if (!image.valid()) return nullptr;

        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        if (!device) return nullptr;

        // bytesPerRow: pixels may have been decoded with padding
        // DecodedImage stores the full row data as-is from NSBitmapImageRep
        size_t bytesPerRow = image.pixels.size() / image.height;

        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
            width:(NSUInteger)image.width
            height:(NSUInteger)image.height
            mipmapped:YES];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> texture = [device newTextureWithDescriptor:desc];
        if (!texture) return nullptr;

        MTLRegion region = MTLRegionMake2D(0, 0, (NSUInteger)image.width, (NSUInteger)image.height);
        [texture replaceRegion:region
                   mipmapLevel:0
                     withBytes:image.pixels.data()
                   bytesPerRow:bytesPerRow];

        // Generate mipmaps
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (commandQueue) {
            id<MTLCommandBuffer> commandBuffer = [commandQueue commandBuffer];
            id<MTLBlitCommandEncoder> blitEncoder = [commandBuffer blitCommandEncoder];
            GenerateMipmaps(blitEncoder, texture);
            [blitEncoder endEncoding];
            [commandBuffer commit];
            [commandBuffer waitUntilCompleted];
        }

        return (__bridge_retained void*)texture;
    }
}

void MetalRenderer::DrawTriangles(const float* vertices, size_t vertexCount,
                                   const uint32_t* indices, size_t indexCount,
                                   const Color& color, float offsetX, float offsetY) {
    if (!vertices || vertexCount == 0 || !indices || indexCount == 0) {
        return;
    }

    // Flush other batches before adding to regular batch to preserve z-ordering
    if (!_texturedVertices.empty()) {
        FlushBatch();
        FlushSDFBatch();
        FlushGradientBatch();
        FlushTexturedBatch();
    } else {
        FlushSDFBatch();
        FlushGradientBatch();
    }

    // Add vertices with offset and current transform applied
    uint32_t baseVertex = static_cast<uint32_t>(_vertices.size());
    _vertices.reserve(_vertices.size() + vertexCount);
    _indices.reserve(_indices.size() + indexCount);

    for (size_t i = 0; i < vertexCount; i++) {
        float x = vertices[i * 2] + offsetX;
        float y = vertices[i * 2 + 1] + offsetY;

        // Apply current transform
        Point transformed = ApplyCurrentTransform(Point(x, y));

        // Apply opacity to color
        float finalAlpha = color.a * _currentOpacity;

        // Add vertex (scaled for Retina)
        _vertices.push_back({
            transformed.x * _scale,
            transformed.y * _scale,
            color.r, color.g, color.b, finalAlpha
        });
    }

    // Add indices (offset by base vertex)
    for (size_t i = 0; i < indexCount; i++) {
        _indices.push_back(baseVertex + indices[i]);
    }
}

void MetalRenderer::DrawTrianglesWithAlpha(const float* vertices, const float* alphas, size_t vertexCount,
                                            const uint32_t* indices, size_t indexCount,
                                            const Color& color, float offsetX, float offsetY) {
    if (!vertices || !alphas || vertexCount == 0 || !indices || indexCount == 0) {
        return;
    }

    // Flush other batches before adding to regular batch to preserve z-ordering
    if (!_texturedVertices.empty()) {
        FlushBatch();
        FlushSDFBatch();
        FlushGradientBatch();
        FlushTexturedBatch();
    } else {
        FlushSDFBatch();
        FlushGradientBatch();
    }

    // Add vertices with offset, transform, and per-vertex alpha applied
    uint32_t baseVertex = static_cast<uint32_t>(_vertices.size());
    _vertices.reserve(_vertices.size() + vertexCount);
    _indices.reserve(_indices.size() + indexCount);

    for (size_t i = 0; i < vertexCount; i++) {
        float x = vertices[i * 2] + offsetX;
        float y = vertices[i * 2 + 1] + offsetY;

        // Apply current transform
        Point transformed = ApplyCurrentTransform(Point(x, y));

        // Apply per-vertex alpha and global opacity to color
        float finalAlpha = color.a * _currentOpacity * alphas[i];

        // Add vertex (scaled for Retina)
        _vertices.push_back({
            transformed.x * _scale,
            transformed.y * _scale,
            color.r, color.g, color.b, finalAlpha
        });
    }

    // Add indices (offset by base vertex)
    for (size_t i = 0; i < indexCount; i++) {
        _indices.push_back(baseVertex + indices[i]);
    }
}

void MetalRenderer::TrackSampleCountedPipeline(void* descriptor, void** slot) {
    MTLRenderPipelineDescriptor* desc = (__bridge MTLRenderPipelineDescriptor*)descriptor;
    // A copy: a caller may change the descriptor and build another pipeline.
    _sampleCountedPipelines.emplace_back((__bridge_retained void*)[desc copy], slot);
}

void MetalRenderer::SetExactRendering(bool on) {
    const int count = on ? 1 : _msaaSampleCount;
    if (count == _actualSampleCount) return;
    // A picture kept at the other sample count is not what this one draws.
    PurgeRetainedLayers(true);
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
    // Rebuild every render pipeline at the new count. Called between frames
    // (App::Render), so no encoder holds the old ones; an in-flight command
    // buffer retains what it uses.
    for (auto& [descriptor, slot] : _sampleCountedPipelines) {
        MTLRenderPipelineDescriptor* desc = (__bridge MTLRenderPipelineDescriptor*)descriptor;
        desc.sampleCount = count;
        NSError* error = nil;
        id<MTLRenderPipelineState> pipeline = [device newRenderPipelineStateWithDescriptor:desc error:&error];
        if (!pipeline) {
            NSLog(@"SetExactRendering: pipeline at %d samples failed: %@", count, error);
            continue;
        }
        if (*slot) CFRelease(*slot);
        *slot = (__bridge_retained void*)pipeline;
    }
    // Render targets follow: the frame's own on its next BeginFrame (a 1x
    // frame draws straight into its drawable, which owns that texture),
    // compositing layers by emptying the (idle) pool.
    if (_msaaTexture && _actualSampleCount > 1) CFRelease(_msaaTexture);
    _msaaTexture = nullptr;
    _actualSampleCount = count;
    if (_stencilTexture) { CFRelease(_stencilTexture); _stencilTexture = nullptr; }
    for (auto& entry : _compositingPool) {
        if (entry.msaaTexture) CFRelease(entry.msaaTexture);
        if (entry.resolveTexture) CFRelease(entry.resolveTexture);
        if (entry.stencilTexture) CFRelease(entry.stencilTexture);
    }
    _compositingPool.clear();
}

void* MetalRenderer::AcquireRenderEncoder() {
    if (_openRenderEncoder && _openRenderTarget == _msaaTexture) {
        // Reused: the flush sets pipeline, viewport and buffers itself, and a
        // scissor only under a clip, so drop the last flush's scissor.
        id<MTLRenderCommandEncoder> enc = (__bridge id<MTLRenderCommandEncoder>)_openRenderEncoder;
        id<MTLTexture> target = (__bridge id<MTLTexture>)_msaaTexture;
        [enc setScissorRect:(MTLScissorRect){ 0, 0, target.width, target.height }];
        return _openRenderEncoder;
    }
    EndRenderEncoder();
    id<MTLCommandBuffer> commandBuffer = (__bridge id<MTLCommandBuffer>)_commandBuffer;
    id<MTLTexture> target = (__bridge id<MTLTexture>)_msaaTexture;
    MTLRenderPassDescriptor* passDesc = [MTLRenderPassDescriptor renderPassDescriptor];
    passDesc.colorAttachments[0].texture = target;
    if (!_frameCleared) {
        passDesc.colorAttachments[0].loadAction = MTLLoadActionClear;
        passDesc.colorAttachments[0].clearColor = GetCompositingClearColor(_clearTransparent || IsInCompositingLayer());
        _frameCleared = true;
    } else {
        passDesc.colorAttachments[0].loadAction = MTLLoadActionLoad;
    }
    // Decided at EndRenderEncoder / EncodeResolve.
    passDesc.colorAttachments[0].storeAction = MTLStoreActionUnknown;
    // A pass that ends with a resolve attached must resolve, so only the pass
    // predicted to be the target's last takes it (an early one would resolve
    // the whole target for nothing); a wrong guess costs a separate resolve.
    TargetPasses& passes = PassesOf(_msaaTexture);
    const bool last = ++passes.current >= passes.previous;
    void* resolve = (target.sampleCount > 1 && last) ? _currentResolveTexture : nullptr;
    if (resolve) passDesc.colorAttachments[0].resolveTexture = (__bridge id<MTLTexture>)resolve;
    id<MTLRenderCommandEncoder> enc = [commandBuffer renderCommandEncoderWithDescriptor:passDesc];
    _openRenderEncoder = (__bridge_retained void*)enc;
    _openRenderTarget = _msaaTexture;
    _openRenderResolve = resolve;
    return _openRenderEncoder;
}

TargetPasses& MetalRenderer::PassesOf(void* target) {
    for (auto& set : _compositingPool) {
        if (set.msaaTexture == target) return set.passes;
    }
    return _framePasses;
}

void MetalRenderer::EndRenderEncoder() {
    if (!_openRenderEncoder) return;
    id<MTLRenderCommandEncoder> enc = (__bridge_transfer id<MTLRenderCommandEncoder>)_openRenderEncoder;
    // Later passes load the target; one opened with a resolve texture must also
    // resolve (a mispredicted last pass).
    [enc setColorStoreAction:_openRenderResolve ? MTLStoreActionStoreAndMultisampleResolve : MTLStoreActionStore
                     atIndex:0];
    [enc endEncoding];
    _openRenderEncoder = nullptr;
    _openRenderTarget = nullptr;
    _openRenderResolve = nullptr;
}

void MetalRenderer::EncodeResolve(void* commandBuffer, void* target, void* destination, bool clear) {
    id<MTLCommandBuffer> cb = (__bridge id<MTLCommandBuffer>)commandBuffer;
    id<MTLTexture> src = (__bridge id<MTLTexture>)target;
    id<MTLTexture> dst = (__bridge id<MTLTexture>)destination;
    if (_openRenderEncoder && _openRenderTarget == target && _openRenderResolve && _openRenderResolve == destination &&
        cb == (__bridge id<MTLCommandBuffer>)_commandBuffer) {
        // The target's last pass: resolve on store, and never write the
        // multisampled target back to memory.
        id<MTLRenderCommandEncoder> enc = (__bridge_transfer id<MTLRenderCommandEncoder>)_openRenderEncoder;
        [enc setColorStoreAction:MTLStoreActionMultisampleResolve atIndex:0];
        [enc endEncoding];
        _openRenderEncoder = nullptr;
        _openRenderTarget = nullptr;
        _openRenderResolve = nullptr;
        return;
    }
    EndRenderEncoder();
    MTLRenderPassDescriptor* pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].texture = src;
    if (clear) {
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].clearColor = GetCompositingClearColor(false);
    } else {
        pass.colorAttachments[0].loadAction = MTLLoadActionLoad;
    }
    if (src.sampleCount > 1) {
        pass.colorAttachments[0].resolveTexture = dst;
        pass.colorAttachments[0].storeAction = MTLStoreActionMultisampleResolve;
        [[cb renderCommandEncoderWithDescriptor:pass] endEncoding];
        return;
    }
    if (clear) {
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        [[cb renderCommandEncoderWithDescriptor:pass] endEncoding];
    }
    if (src == dst) return;  // a 1x frame drew into its drawable already
    id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
    [blit copyFromTexture:src sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0)
               sourceSize:MTLSizeMake(std::min(src.width, dst.width), std::min(src.height, dst.height), 1)
                toTexture:dst destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0, 0, 0)];
    [blit endEncoding];
}

void MetalRenderer::UpdateMSAATexture(int width, int height) {
    // The frame's multisampled render target (a 1x frame draws into its
    // drawable instead; see BeginFrame).
    if (_msaaTexture) {
        id<MTLTexture> existing = (__bridge id<MTLTexture>)_msaaTexture;
        if (static_cast<int>(existing.width) == width && static_cast<int>(existing.height) == height) {
            return;  // Size unchanged, no update needed
        }
        // Release old texture
        CFRelease(_msaaTexture);
        _msaaTexture = nullptr;
    }

    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;

    MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                    width:width
                                                                                   height:height
                                                                                mipmapped:NO];
    desc.textureType = MTLTextureType2DMultisample;
    desc.sampleCount = _actualSampleCount;
    desc.usage = MTLTextureUsageRenderTarget;
    desc.storageMode = MTLStorageModePrivate;

    _msaaTexture = (__bridge_retained void*)[device newTextureWithDescriptor:desc];
}

void MetalRenderer::UpdateStencilTexture(int width, int height) {
    // Check if we need to create or resize the stencil texture
    if (_stencilTexture) {
        id<MTLTexture> existing = (__bridge id<MTLTexture>)_stencilTexture;
        if (static_cast<int>(existing.width) == width && static_cast<int>(existing.height) == height) {
            return;  // Size unchanged, no update needed
        }
        // Release old texture
        CFRelease(_stencilTexture);
        _stencilTexture = nullptr;
    }

    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;

    MTLTextureDescriptor* desc = [[MTLTextureDescriptor alloc] init];
    desc.textureType = (_actualSampleCount > 1) ? MTLTextureType2DMultisample : MTLTextureType2D;
    desc.pixelFormat = MTLPixelFormatStencil8;
    desc.width = width;
    desc.height = height;
    desc.sampleCount = _actualSampleCount;
    desc.usage = MTLTextureUsageRenderTarget;
    desc.storageMode = MTLStorageModePrivate;

    _stencilTexture = (__bridge_retained void*)[device newTextureWithDescriptor:desc];
}

void MetalRenderer::PushRoundedClip(const Rect& rect, float cornerRadius) {
    // Flush all pending geometry before changing clip state
    FlushBatch();
    FlushSDFBatch();
    FlushGradientBatch();
    FlushTexturedBatch();

    // Apply current transform to rect and scale for Retina
    Rect r = ApplyCurrentTransform(rect);

    // The clip rect is in transformed space (zoom applied), but cornerRadius
    // is in local space. Derive the zoom scale from the rect size ratio so
    // the corner radius scales with the element under zoom/pan transforms.
    float transformScale = 1.0f;
    if (rect.width > 0.0f) {
        transformScale = r.width / rect.width;
    } else if (rect.height > 0.0f) {
        transformScale = r.height / rect.height;
    }

    SdfClipRect clip;
    clip.x = r.x * _scale;
    clip.y = r.y * _scale;
    clip.width = r.width * _scale;
    clip.height = r.height * _scale;
    clip.cornerRadius = cornerRadius * transformScale * _scale;
    _sdfClipStack.push_back(clip);
}

void MetalRenderer::PopRoundedClip() {
    if (_sdfClipStack.empty()) return;

    // Flush all pending geometry before changing clip state
    FlushBatch();
    FlushSDFBatch();
    FlushGradientBatch();
    FlushTexturedBatch();

    _sdfClipStack.pop_back();
}

// Debug Visualization

void MetalRenderer::ToggleDebugMode() {
    switch (_debugMode) {
        case DebugMode::None:
            _debugMode = DebugMode::ShowBounds;
            break;
        case DebugMode::ShowBounds:
            _debugMode = DebugMode::All;
            break;
        default:
            _debugMode = DebugMode::None;
            break;
    }
}

void MetalRenderer::RecordDebugDraw(const Rect& bounds, BatchType batchType) {
    if (_debugMode == DebugMode::None) return;

    DebugDrawInfo info;
    info.bounds = bounds;
    info.transform = _currentTransform;
    info.batchType = batchType;
    info.drawOrder = _debugDrawOrder++;
    _debugDrawCalls.push_back(info);
}

Color MetalRenderer::GetBatchTypeColor(BatchType type) const {
    switch (type) {
        case BatchType::Regular:
            return Color(0.2f, 0.6f, 1.0f, 0.8f);  // Blue
        case BatchType::SDF:
            return Color(0.2f, 1.0f, 0.4f, 0.8f);  // Green
        case BatchType::Gradient:
            return Color(1.0f, 0.9f, 0.2f, 0.8f);  // Yellow
        case BatchType::Textured:
            return Color(1.0f, 0.5f, 0.2f, 0.8f);  // Orange
        default:
            return Color(1.0f, 1.0f, 1.0f, 0.8f);  // White
    }
}

// 7-segment display patterns for digits 0-9
// Each segment: top, top-right, bottom-right, bottom, bottom-left, top-left, middle
static const bool SEGMENT_PATTERNS[10][7] = {
    {1, 1, 1, 1, 1, 1, 0}, // 0
    {0, 1, 1, 0, 0, 0, 0}, // 1
    {1, 1, 0, 1, 1, 0, 1}, // 2
    {1, 1, 1, 1, 0, 0, 1}, // 3
    {0, 1, 1, 0, 0, 1, 1}, // 4
    {1, 0, 1, 1, 0, 1, 1}, // 5
    {1, 0, 1, 1, 1, 1, 1}, // 6
    {1, 1, 1, 0, 0, 0, 0}, // 7
    {1, 1, 1, 1, 1, 1, 1}, // 8
    {1, 1, 1, 1, 0, 1, 1}, // 9
};

void MetalRenderer::RenderDebugOverlay() {
    // Temporarily disable clipping for debug overlay
    bool hadClip = _hasClip;
    _hasClip = false;

    // Render element debug info if any
    if (!_debugDrawCalls.empty()) {
        for (const auto& info : _debugDrawCalls) {
            Color color = hasFlag(_debugMode, DebugMode::ShowBatchType)
                ? GetBatchTypeColor(info.batchType)
                : Color(1.0f, 0.3f, 0.3f, 0.7f);  // Default red

            // Transform the 4 corners of the bounds rect
            const Rect& r = info.bounds;
            const Mat3& t = info.transform;
            Point c0 = t.Transform(Point(r.x, r.y));
            Point c1 = t.Transform(Point(r.x + r.width, r.y));
            Point c2 = t.Transform(Point(r.x + r.width, r.y + r.height));
            Point c3 = t.Transform(Point(r.x, r.y + r.height));

            if (hasFlag(_debugMode, DebugMode::ShowBounds)) {
                // Draw outline as 4 thin quads along the transformed edges
                float strokeWidth = 1.0f;

                // Helper: draw a line segment as a thin quad with perpendicular thickness
                auto drawLine = [&](Point a, Point b) {
                    float dx = b.x - a.x;
                    float dy = b.y - a.y;
                    float len = std::sqrt(dx * dx + dy * dy);
                    if (len < 0.001f) return;
                    // Perpendicular normal
                    float nx = -dy / len * strokeWidth * 0.5f;
                    float ny =  dx / len * strokeWidth * 0.5f;

                    uint32_t base = static_cast<uint32_t>(_vertices.size());
                    AddVertex(a.x + nx, a.y + ny, color);
                    AddVertex(b.x + nx, b.y + ny, color);
                    AddVertex(b.x - nx, b.y - ny, color);
                    AddVertex(a.x - nx, a.y - ny, color);
                    AddTriangle(base, base + 1, base + 2);
                    AddTriangle(base, base + 2, base + 3);
                };

                drawLine(c0, c1);  // Top
                drawLine(c1, c2);  // Right
                drawLine(c2, c3);  // Bottom
                drawLine(c3, c0);  // Left
            }

            if (hasFlag(_debugMode, DebugMode::ShowDrawOrder)) {
                float intensity = std::min(1.0f, static_cast<float>(info.drawOrder) / 20.0f);
                Color orderColor(intensity, intensity, intensity, 0.9f);

                // Draw a small square at the transformed top-left corner
                float size = 8.0f;
                Rect orderRect(c0.x + 2, c0.y + 2, size, size);
                AddQuad(orderRect, orderColor);

                Color borderColor = GetBatchTypeColor(info.batchType);
                float bw = 1.0f;
                AddQuad(Rect(orderRect.x - bw, orderRect.y - bw, orderRect.width + 2*bw, bw), borderColor);
                AddQuad(Rect(orderRect.x - bw, orderRect.y + orderRect.height, orderRect.width + 2*bw, bw), borderColor);
                AddQuad(Rect(orderRect.x - bw, orderRect.y, bw, orderRect.height), borderColor);
                AddQuad(Rect(orderRect.x + orderRect.width, orderRect.y, bw, orderRect.height), borderColor);
            }
        }
    }

    // Render FPS counter if enabled
    if (hasFlag(_debugMode, DebugMode::ShowFPS)) {
        // Draw FPS in top-right corner using 7-segment display style
        float digitWidth = 12.0f;
        float digitHeight = 20.0f;
        float segmentThickness = 2.0f;
        float digitSpacing = 4.0f;
        float padding = 10.0f;
        float topPadding = 38.0f;  // Account for native titlebar

        // Format FPS as integer
        int fps = static_cast<int>(_currentFPS + 0.5f);
        if (fps > 999) fps = 999;
        if (fps < 0) fps = 0;

        // Calculate how many digits we need
        int numDigits = 1;
        if (fps >= 10) numDigits = 2;
        if (fps >= 100) numDigits = 3;

        // Position in top-right corner (accounting for scale and titlebar)
        float totalWidth = numDigits * digitWidth + (numDigits - 1) * digitSpacing;
        float startX = (_width / _scale) - padding - totalWidth;
        float startY = topPadding;

        // Draw background
        Color bgColor(0.0f, 0.0f, 0.0f, 0.6f);
        AddQuad(Rect(startX - 6, startY - 4, totalWidth + 12, digitHeight + 8), bgColor);

        // Choose color based on FPS (green = good, yellow = ok, red = bad)
        Color fpsColor;
        if (fps >= 55) {
            fpsColor = Color(0.0f, 1.0f, 0.3f, 1.0f);  // Green
        } else if (fps >= 30) {
            fpsColor = Color(1.0f, 0.8f, 0.0f, 1.0f);  // Yellow
        } else {
            fpsColor = Color(1.0f, 0.2f, 0.2f, 1.0f);  // Red
        }

        // Draw each digit
        int tempFps = fps;
        for (int d = numDigits - 1; d >= 0; d--) {
            int digit = tempFps % 10;
            tempFps /= 10;

            float x = startX + d * (digitWidth + digitSpacing);
            float y = startY;
            float hh = digitHeight / 2;
            float t = segmentThickness;

            const bool* seg = SEGMENT_PATTERNS[digit];

            // Segment 0: Top horizontal
            if (seg[0]) AddQuad(Rect(x + t, y, digitWidth - 2*t, t), fpsColor);
            // Segment 1: Top-right vertical
            if (seg[1]) AddQuad(Rect(x + digitWidth - t, y + t, t, hh - t), fpsColor);
            // Segment 2: Bottom-right vertical
            if (seg[2]) AddQuad(Rect(x + digitWidth - t, y + hh, t, hh - t), fpsColor);
            // Segment 3: Bottom horizontal
            if (seg[3]) AddQuad(Rect(x + t, y + digitHeight - t, digitWidth - 2*t, t), fpsColor);
            // Segment 4: Bottom-left vertical
            if (seg[4]) AddQuad(Rect(x, y + hh, t, hh - t), fpsColor);
            // Segment 5: Top-left vertical
            if (seg[5]) AddQuad(Rect(x, y + t, t, hh - t), fpsColor);
            // Segment 6: Middle horizontal
            if (seg[6]) AddQuad(Rect(x + t, y + hh - t/2, digitWidth - 2*t, t), fpsColor);
        }

        // Draw frame timing below FPS (layout time / render time in ms)
        // Using same 7-segment style but smaller
        float smallDigitWidth = 8.0f;
        float smallDigitHeight = 12.0f;
        float smallSegmentThickness = 1.5f;
        float smallDigitSpacing = 2.0f;
        float timingY = startY + digitHeight + 12.0f;

        // Layout time in ms (left)
        int layoutMs = static_cast<int>((_lastLayoutTimeUs + 500) / 1000);  // Round to nearest ms
        if (layoutMs > 99) layoutMs = 99;

        // Render time in ms (right)
        int renderMs = static_cast<int>((_lastRenderTimeUs + 500) / 1000);
        if (renderMs > 99) renderMs = 99;

        // Draw "L:" prefix area
        float timingTotalWidth = 80.0f;  // Fixed width for timing display
        float timingStartX = (_width / _scale) - padding - timingTotalWidth;

        // Background for timing
        AddQuad(Rect(timingStartX - 4, timingY - 2, timingTotalWidth + 8, smallDigitHeight + 4), bgColor);

        // Choose colors based on timing (green < 2ms, yellow 2-8ms, red > 8ms)
        auto getTimingColor = [](int ms) -> Color {
            if (ms <= 2) return Color(0.0f, 1.0f, 0.3f, 1.0f);  // Green
            if (ms <= 8) return Color(1.0f, 0.8f, 0.0f, 1.0f);  // Yellow
            return Color(1.0f, 0.2f, 0.2f, 1.0f);               // Red
        };

        Color layoutColor = getTimingColor(layoutMs);
        Color renderColor = getTimingColor(renderMs);

        // Draw "L" indicator (simple L shape)
        float lx = timingStartX;
        AddQuad(Rect(lx, timingY, smallSegmentThickness, smallDigitHeight), layoutColor);
        AddQuad(Rect(lx, timingY + smallDigitHeight - smallSegmentThickness, 5.0f, smallSegmentThickness), layoutColor);

        // Draw layout time digits
        float layoutDigitX = lx + 8.0f;
        for (int d = 1; d >= 0; d--) {
            int digit = (d == 1) ? (layoutMs / 10) : (layoutMs % 10);
            float x = layoutDigitX + (1 - d) * (smallDigitWidth + smallDigitSpacing);
            float y = timingY;
            float hh = smallDigitHeight / 2;
            float t = smallSegmentThickness;

            const bool* seg = SEGMENT_PATTERNS[digit];
            if (seg[0]) AddQuad(Rect(x + t, y, smallDigitWidth - 2*t, t), layoutColor);
            if (seg[1]) AddQuad(Rect(x + smallDigitWidth - t, y + t, t, hh - t), layoutColor);
            if (seg[2]) AddQuad(Rect(x + smallDigitWidth - t, y + hh, t, hh - t), layoutColor);
            if (seg[3]) AddQuad(Rect(x + t, y + smallDigitHeight - t, smallDigitWidth - 2*t, t), layoutColor);
            if (seg[4]) AddQuad(Rect(x, y + hh, t, hh - t), layoutColor);
            if (seg[5]) AddQuad(Rect(x, y + t, t, hh - t), layoutColor);
            if (seg[6]) AddQuad(Rect(x + t, y + hh - t/2, smallDigitWidth - 2*t, t), layoutColor);
        }

        // Draw "R" indicator (simple R shape - vertical line + small hook)
        float rx = timingStartX + 42.0f;
        AddQuad(Rect(rx, timingY, smallSegmentThickness, smallDigitHeight), renderColor);
        AddQuad(Rect(rx, timingY, 5.0f, smallSegmentThickness), renderColor);
        AddQuad(Rect(rx + 4.0f, timingY, smallSegmentThickness, smallDigitHeight/2), renderColor);
        AddQuad(Rect(rx, timingY + smallDigitHeight/2 - smallSegmentThickness/2, 5.0f, smallSegmentThickness), renderColor);

        // Draw render time digits
        float renderDigitX = rx + 8.0f;
        for (int d = 1; d >= 0; d--) {
            int digit = (d == 1) ? (renderMs / 10) : (renderMs % 10);
            float x = renderDigitX + (1 - d) * (smallDigitWidth + smallDigitSpacing);
            float y = timingY;
            float hh = smallDigitHeight / 2;
            float t = smallSegmentThickness;

            const bool* seg = SEGMENT_PATTERNS[digit];
            if (seg[0]) AddQuad(Rect(x + t, y, smallDigitWidth - 2*t, t), renderColor);
            if (seg[1]) AddQuad(Rect(x + smallDigitWidth - t, y + t, t, hh - t), renderColor);
            if (seg[2]) AddQuad(Rect(x + smallDigitWidth - t, y + hh, t, hh - t), renderColor);
            if (seg[3]) AddQuad(Rect(x + t, y + smallDigitHeight - t, smallDigitWidth - 2*t, t), renderColor);
            if (seg[4]) AddQuad(Rect(x, y + hh, t, hh - t), renderColor);
            if (seg[5]) AddQuad(Rect(x, y + t, t, hh - t), renderColor);
            if (seg[6]) AddQuad(Rect(x + t, y + hh - t/2, smallDigitWidth - 2*t, t), renderColor);
        }
    }

    // Flush the debug overlay geometry
    FlushBatch();

    // Restore clip state
    _hasClip = hadClip;
}

bool MetalRenderer::CaptureScreenshot(const std::string& path) {
    @autoreleasepool {
        // Use the persistent readback texture (updated each frame in EndFrame)
        id<MTLTexture> sourceTexture = (__bridge id<MTLTexture>)_readbackTexture;

        if (!sourceTexture) {
            NSLog(@"CaptureScreenshot: No readback texture available (no frame rendered yet)");
            return false;
        }

        NSUInteger width = sourceTexture.width;
        NSUInteger height = sourceTexture.height;
        NSUInteger bytesPerRow = width * 4;

        // Read pixel data directly from readback texture (it's already in shared storage)
        NSUInteger dataSize = height * bytesPerRow;
        std::vector<uint8_t> pixelData(dataSize);
        [sourceTexture getBytes:pixelData.data()
                    bytesPerRow:bytesPerRow
                     fromRegion:MTLRegionMake2D(0, 0, width, height)
                    mipmapLevel:0];

        // Convert BGRA to RGBA
        for (NSUInteger i = 0; i < dataSize; i += 4) {
            std::swap(pixelData[i], pixelData[i + 2]);
        }

        // Create CGImage from pixel data
        CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
        CGContextRef context = CGBitmapContextCreate(pixelData.data(), width, height, 8, bytesPerRow,
                                                     colorSpace, kCGImageAlphaPremultipliedLast);

        if (!context) {
            CGColorSpaceRelease(colorSpace);
            NSLog(@"CaptureScreenshot: Failed to create bitmap context");
            return false;
        }

        CGImageRef image = CGBitmapContextCreateImage(context);
        CGContextRelease(context);
        CGColorSpaceRelease(colorSpace);

        if (!image) {
            NSLog(@"CaptureScreenshot: Failed to create CGImage");
            return false;
        }

        // Write PNG file using ImageIO
        NSString* nsPath = [NSString stringWithUTF8String:path.c_str()];
        NSURL* url = [NSURL fileURLWithPath:nsPath];

        CGImageDestinationRef destination = CGImageDestinationCreateWithURL((__bridge CFURLRef)url,
                                                                            kUTTypePNG, 1, NULL);
        if (!destination) {
            CGImageRelease(image);
            NSLog(@"CaptureScreenshot: Failed to create image destination");
            return false;
        }

        CGImageDestinationAddImage(destination, image, NULL);
        bool success = CGImageDestinationFinalize(destination);

        CFRelease(destination);
        CGImageRelease(image);

        if (!success) {
            NSLog(@"CaptureScreenshot: Failed to write PNG file");
        }

        return success;
    }
}

bool MetalRenderer::ReadbackFrame(std::vector<uint8_t>& bgra, int& width, int& height) {
    @autoreleasepool {
        id<MTLTexture> sourceTexture = (__bridge id<MTLTexture>)_readbackTexture;
        if (!sourceTexture) return false;
        width = static_cast<int>(sourceTexture.width);
        height = static_cast<int>(sourceTexture.height);
        const NSUInteger bytesPerRow = sourceTexture.width * 4;
        bgra.resize(bytesPerRow * sourceTexture.height);
        [sourceTexture getBytes:bgra.data()
                    bytesPerRow:bytesPerRow
                     fromRegion:MTLRegionMake2D(0, 0, sourceTexture.width, sourceTexture.height)
                    mipmapLevel:0];
        return true;
    }
}

bool MetalRenderer::ReadPixel(int x, int y, uint8_t* rgba) {
    // Logical point -> the physical pixel at its top-left.
    return ReadDevicePixel(static_cast<int>(x * _scale), static_cast<int>(y * _scale), rgba);
}

bool MetalRenderer::ReadDevicePixel(int px, int py, uint8_t* rgba) {
    @autoreleasepool {
        // Use the persistent readback texture (updated each frame in EndFrame)
        id<MTLTexture> sourceTexture = (__bridge id<MTLTexture>)_readbackTexture;

        if (!sourceTexture) {
            return false;
        }

        NSUInteger width = sourceTexture.width;
        NSUInteger height = sourceTexture.height;

        // Bounds check
        if (px < 0 || px >= (int)width || py < 0 || py >= (int)height) {
            return false;
        }

        // Read the pixel directly from readback texture (it's in shared storage)
        // We need to read a row at a time, so calculate the offset
        NSUInteger bytesPerRow = width * 4;
        std::vector<uint8_t> rowData(bytesPerRow);
        [sourceTexture getBytes:rowData.data()
                    bytesPerRow:bytesPerRow
                     fromRegion:MTLRegionMake2D(0, py, width, 1)
                    mipmapLevel:0];

        // Get the pixel at px (BGRA format)
        int offset = px * 4;
        rgba[0] = rowData[offset + 2];  // R (from B)
        rgba[1] = rowData[offset + 1];  // G
        rgba[2] = rowData[offset + 0];  // B (from R)
        rgba[3] = rowData[offset + 3];  // A

        return true;
    }
}

// #429: readback + export callers expect a 4-byte RGBA8/BGRA8 buffer, but a 16F
// opt-in data intermediate (bevel/distance height) is 8 bytes/px. Convert on read
// so readback stays transparent (node thumbnails, CPU fallbacks, tests) instead of
// truncating - these are display/verify reads, so the 8-bit round is acceptable;
// the precise 16F path is only the GPU-to-GPU chain that never routes through here.
static void ReadTexelsFormatAware(id<MTLTexture> tex, int width, int height, uint8_t* pixelData) {
    const size_t n = (size_t)width * (size_t)height * 4;
    if (tex.pixelFormat == MTLPixelFormatRGBA16Float) {
        std::vector<__fp16> half(n);
        [tex getBytes:half.data()
          bytesPerRow:(NSUInteger)width * 8
           fromRegion:MTLRegionMake2D(0, 0, (NSUInteger)width, (NSUInteger)height)
          mipmapLevel:0];
        for (size_t i = 0; i < n; i++) {
            float v = (float)half[i];
            v = v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v);
            pixelData[i] = (uint8_t)(v * 255.0f + 0.5f);
        }
    } else if (tex.pixelFormat == MTLPixelFormatRGBA32Float) {
        std::vector<float> full(n);
        [tex getBytes:full.data()
          bytesPerRow:(NSUInteger)width * 16
           fromRegion:MTLRegionMake2D(0, 0, (NSUInteger)width, (NSUInteger)height)
          mipmapLevel:0];
        for (size_t i = 0; i < n; i++) {
            float v = full[i];
            v = v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v);
            pixelData[i] = (uint8_t)(v * 255.0f + 0.5f);
        }
    } else {
        [tex getBytes:pixelData
          bytesPerRow:(NSUInteger)width * 4
           fromRegion:MTLRegionMake2D(0, 0, (NSUInteger)width, (NSUInteger)height)
          mipmapLevel:0];
    }
}

// A texture the CPU can read with every GPU write to it finished: a
// private-storage texture (RotateTexture90, ResizeTexture, ...) is blitted to
// a shared staging copy; a managed one is synchronized in place, and a shared
// one waits behind a read of it.
// Without the sync, getBytes: may read stale data from textures written by
// compute shaders (brush stamps, blends). nil on failure.
static id<MTLTexture> TextureForCPURead(id<MTLDevice> device, id<MTLCommandQueue> commandQueue,
                                        id<MTLTexture> tex, int width, int height) {
    if (tex.storageMode == MTLStorageModePrivate) {
        if (!commandQueue || !device) return nil;
        MTLTextureDescriptor* stagingDesc =
            [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:tex.pixelFormat
                                                              width:(NSUInteger)width
                                                             height:(NSUInteger)height
                                                          mipmapped:NO];
        stagingDesc.storageMode = MTLStorageModeShared;
        stagingDesc.usage = MTLTextureUsageShaderRead;
        id<MTLTexture> staging = [device newTextureWithDescriptor:stagingDesc];
        if (!staging) return nil;

        id<MTLCommandBuffer> cmdBuf = [commandQueue commandBuffer];
        id<MTLBlitCommandEncoder> blit = [cmdBuf blitCommandEncoder];
        [blit copyFromTexture:tex
                  sourceSlice:0
                  sourceLevel:0
                 sourceOrigin:MTLOriginMake(0, 0, 0)
                   sourceSize:MTLSizeMake((NSUInteger)width, (NSUInteger)height, 1)
                    toTexture:staging
             destinationSlice:0
             destinationLevel:0
            destinationOrigin:MTLOriginMake(0, 0, 0)];
        [blit endEncoding];
        [cmdBuf commit];
        [cmdBuf waitUntilCompleted];
        return staging;
    }
    if (commandQueue) {
        id<MTLCommandBuffer> syncBuffer = [commandQueue commandBuffer];
        id<MTLBlitCommandEncoder> blit = [syncBuffer blitCommandEncoder];
        if (tex.storageMode == MTLStorageModeManaged) {
            [blit synchronizeTexture:tex slice:0 level:0];
        } else if (device) {
            // One texel: the wait then covers every write to `tex` before it.
            [blit copyFromTexture:tex sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0)
                       sourceSize:MTLSizeMake(1, 1, 1)
                         toBuffer:[device newBufferWithLength:16 options:MTLResourceStorageModeShared]
                destinationOffset:0 destinationBytesPerRow:16 destinationBytesPerImage:16];
        }
        [blit endEncoding];
        [syncBuffer commit];
        [syncBuffer waitUntilCompleted];
    }
    return tex;
}

bool MetalRenderer::ReadTextureData(void* texture, int width, int height, uint8_t* pixelData) {
    @autoreleasepool {
        if (!texture || !pixelData || width <= 0 || height <= 0) return false;
        id<MTLTexture> readable = TextureForCPURead((__bridge id<MTLDevice>)_device,
            (__bridge id<MTLCommandQueue>)_commandQueue, (__bridge id<MTLTexture>)texture, width, height);
        if (!readable) return false;
        ReadTexelsFormatAware(readable, width, height, pixelData);
        return true;
    }
}

bool MetalRenderer::ReadTextureDataFloat(void* texture, int width, int height, float* out) {
    @autoreleasepool {
        if (!texture || !out || width <= 0 || height <= 0) return false;
        id<MTLTexture> readable = TextureForCPURead((__bridge id<MTLDevice>)_device,
            (__bridge id<MTLCommandQueue>)_commandQueue, (__bridge id<MTLTexture>)texture, width, height);
        if (!readable) return false;
        const size_t n = (size_t)width * (size_t)height * 4;
        const MTLRegion region = MTLRegionMake2D(0, 0, (NSUInteger)width, (NSUInteger)height);
        switch (readable.pixelFormat) {
            case MTLPixelFormatRGBA16Float: {
                std::vector<__fp16> half(n);
                [readable getBytes:half.data() bytesPerRow:(NSUInteger)width * 8 fromRegion:region mipmapLevel:0];
                for (size_t i = 0; i < n; i++) out[i] = (float)half[i];
                return true;
            }
            case MTLPixelFormatRGBA32Float:
                [readable getBytes:out bytesPerRow:(NSUInteger)width * 16 fromRegion:region mipmapLevel:0];
                return true;
            case MTLPixelFormatRGBA8Unorm:
            case MTLPixelFormatBGRA8Unorm: {
                std::vector<uint8_t> bytes(n);
                [readable getBytes:bytes.data() bytesPerRow:(NSUInteger)width * 4 fromRegion:region mipmapLevel:0];
                const bool bgra = readable.pixelFormat == MTLPixelFormatBGRA8Unorm;
                for (size_t i = 0; i < n; i += 4) {
                    out[i]     = bytes[i + (bgra ? 2 : 0)] / 255.0f;
                    out[i + 1] = bytes[i + 1] / 255.0f;
                    out[i + 2] = bytes[i + (bgra ? 0 : 2)] / 255.0f;
                    out[i + 3] = bytes[i + 3] / 255.0f;
                }
                return true;
            }
            default:
                return false;
        }
    }
}

uint64_t MetalRenderer::BeginReadback(void* texture, int width, int height) {
    @autoreleasepool {
        if (!texture || width <= 0 || height <= 0 || !_device || !_commandQueue) return 0;
        // An open compute batch (eval thread only, never the main thread)
        // holds earlier work uncommitted; a separate buffer would run ahead
        // of it. Read synchronously there instead.
        if (tl_computeBatch) return 0;
        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        IRenderer::ReadbackFormat format;
        if (tex.pixelFormat == MTLPixelFormatRGBA8Unorm) format = IRenderer::ReadbackFormat::RGBA8;
        else if (tex.pixelFormat == MTLPixelFormatBGRA8Unorm) format = IRenderer::ReadbackFormat::BGRA8;
        else return 0;   // float intermediates: ReadTextureData converts them
        if (!_readbackStore) _readbackStore = std::make_unique<ReadbackStore>();
        ReadbackStore& store = *_readbackStore;

        const bool diag = ReadbackDiagEnabled();
        const double t0 = diag ? ReadbackDiagMs() : 0.0;
        const size_t rowBytes = (size_t)width * 4;
        const size_t bytes = rowBytes * (size_t)height;
        bool reused = false;
        id<MTLBuffer> buffer = store.pool->Acquire((__bridge id<MTLDevice>)_device, bytes, &reused);
        if (!buffer) return 0;
        const double tAcquired = diag ? ReadbackDiagMs() : 0.0;
        id<MTLCommandBuffer> cmd = [(__bridge id<MTLCommandQueue>)_commandQueue commandBuffer];
        if (!cmd) { store.pool->Return(buffer); return 0; }
        id<MTLBlitCommandEncoder> blit = [cmd blitCommandEncoder];
        [blit copyFromTexture:tex
                  sourceSlice:0
                  sourceLevel:0
                 sourceOrigin:MTLOriginMake(0, 0, 0)
                   sourceSize:MTLSizeMake((NSUInteger)width, (NSUInteger)height, 1)
                     toBuffer:buffer
            destinationOffset:0
       destinationBytesPerRow:rowBytes
     destinationBytesPerImage:bytes];
        [blit endEncoding];
        // The queue is in order: this copy runs after every buffer already
        // committed, the crop included, and before anything committed later.
        auto state = std::make_shared<std::atomic<int>>(0);
        [cmd addCompletedHandler:^(id<MTLCommandBuffer> cb) {
            state->store(cb.status == MTLCommandBufferStatusCompleted ? 1 : 2);
        }];
        [cmd commit];
        if (diag) {
            const double t1 = ReadbackDiagMs();
            const ReadbackStagingStats s = ReadbackStagingStatsForTests();
            fprintf(stderr, "[TL-MAIN] metal BeginReadback %dx%d staging=%s %.2f copy+commit=%.2f total=%.2f ms"
                    " (pool: created=%llu reused=%llu larger=%llu returned=%llu evicted=%llu refused=%llu)\n",
                    width, height, reused ? "pooled" : "new", tAcquired - t0, t1 - tAcquired, t1 - t0,
                    (unsigned long long)s.created, (unsigned long long)s.reused, (unsigned long long)s.reusedLarger,
                    (unsigned long long)s.returned, (unsigned long long)s.evicted, (unsigned long long)s.refused);
        }

        const uint64_t ticket = store.next++;
        ReadbackStore::Live entry;
        entry.buffer = buffer;
        entry.cmd = cmd;
        entry.state = std::move(state);
        entry.rowBytes = rowBytes;
        entry.width = width;
        entry.height = height;
        entry.format = format;
        store.live.emplace(ticket, std::move(entry));
        return ticket;
    }
}

IRenderer::ReadbackState MetalRenderer::PollReadback(uint64_t ticket, ReadbackView& out) {
    if (!_readbackStore) return ReadbackState::Failed;
    ReadbackStore& store = *_readbackStore;
    auto it = store.live.find(ticket);
    if (it == store.live.end()) return ReadbackState::Failed;
    const int s = it->second.state->load();
    if (s == 0) return ReadbackState::Pending;
    ReadbackStore::Live entry = std::move(it->second);
    store.live.erase(it);
    if (s != 1) {
        if (entry.cmd.error) {
            fprintf(stderr, "[metal] async readback failed: %s\n",
                    [[entry.cmd.error localizedDescription] UTF8String]);
        }
        store.pool->Return(entry.buffer);
        return ReadbackState::Failed;
    }
    auto lease = std::make_shared<ReadbackLease>();
    lease->pool = store.pool;
    lease->buffer = entry.buffer;
    out.data = static_cast<const uint8_t*>(entry.buffer.contents);
    out.owner = std::shared_ptr<const void>(std::move(lease));
    out.rowBytes = entry.rowBytes;
    out.width = entry.width;
    out.height = entry.height;
    out.format = entry.format;
    return ReadbackState::Ready;
}

IRenderer::ReadbackState MetalRenderer::WaitReadback(uint64_t ticket, ReadbackView& out) {
    if (!_readbackStore) return ReadbackState::Failed;
    auto it = _readbackStore->live.find(ticket);
    if (it == _readbackStore->live.end()) return ReadbackState::Failed;
    [it->second.cmd waitUntilCompleted];
    // The completed handler can run just after waitUntilCompleted returns;
    // the status is final either way.
    if (it->second.state->load() == 0) {
        it->second.state->store(it->second.cmd.status == MTLCommandBufferStatusCompleted ? 1 : 2);
    }
    return PollReadback(ticket, out);
}

void MetalRenderer::CancelReadback(uint64_t ticket) {
    if (!_readbackStore) return;
    // Dropping our reference is safe mid-copy: the committed command buffer
    // retains the buffer until the GPU is done. It is not pooled again.
    _readbackStore->live.erase(ticket);
}

// ExportTextureToFile lives in MetalRenderer+Export.mm.

// Output format preservation (#574)

/// Float pixel formats used by the pipeline's data intermediates (#429/#430).
static inline bool MagerieIsFloatFormat(MTLPixelFormat f) {
    return f == MTLPixelFormatRGBA16Float || f == MTLPixelFormatRGBA32Float;
}

IRenderer::ShaderOutputFormat MetalRenderer::GetTextureFormat(void* texture) {
    id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
    if (!tex) return ShaderOutputFormat::RGBA8;
    if (tex.pixelFormat == MTLPixelFormatRGBA32Float) return ShaderOutputFormat::RGBA32F;
    if (tex.pixelFormat == MTLPixelFormatRGBA16Float) return ShaderOutputFormat::RGBA16F;
    return ShaderOutputFormat::RGBA8;
}

/// Pick a native op's output format so a 16F/32F chain survives the hop (#574).
///
/// Roughly half the ops allocated their output at a hardcoded RGBA8, so a
/// `bevel -> transform` chain silently re-quantized and threw away the precision
/// #429 opted into. Only the FLOAT formats are carried through: an 8-bit input
/// (RGBA8, or the BGRA8 that canvas/session textures use) still gets an RGBA8
/// output, so every non-float path stays byte-identical and the canvas hot path
/// is untouched. That is deliberately narrower than mirroring pixelFormat
/// wholesale - BGRA8 compute stores are not universal, and the ShaderOutputFormat
/// MatchInput contract already maps a legacy BGRA8 input to RGBA8 on Windows.
static inline MTLPixelFormat MageriePreserveFloatFormat(id<MTLTexture> tex) {
    return (tex && MagerieIsFloatFormat(tex.pixelFormat)) ? tex.pixelFormat
                                                          : MTLPixelFormatRGBA8Unorm;
}

/// 2 for RGBA32F, 1 for RGBA16F, 0 for every 8-bit format.
static inline int MagerieFloatRank(MTLPixelFormat f) {
    return f == MTLPixelFormatRGBA32Float ? 2 : (f == MTLPixelFormatRGBA16Float ? 1 : 0);
}

/// MageriePreserveFloatFormat over several inputs: the widest float format
/// among them (32F over 16F), RGBA8 when every input is 8-bit or nil. An op
/// that combines inputs keeps a float height on ANY of them, not only the first
/// (docs/design/height-precision.md rule 1).
static inline MTLPixelFormat MagerieWidestFloatFormat(std::initializer_list<id<MTLTexture>> texs) {
    MTLPixelFormat out = MTLPixelFormatRGBA8Unorm;
    for (id<MTLTexture> t : texs) {
        if (t && MagerieFloatRank(t.pixelFormat) > MagerieFloatRank(out)) out = t.pixelFormat;
    }
    return out;
}


// Procedural Texture Generation (GPU Compute)

void* MetalRenderer::GenerateNoiseTexture(int width, int height, int noiseType,
                                          float scale, float scaleY, int seed, int octaves, float persistence,
                                          float offsetX, float offsetY,
                                          int voronoiMode,
                                          float lacunarity, float warp, int fractal,
                                          bool tile, bool float32) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || width <= 0 || height <= 0) return nullptr;

        // Output texture: RGBA8, or RGBA32F for Bit Depth 32 (the same
        // values without the 8-bit rounding; the kernel never dithers).
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:(float32 ? MTLPixelFormatRGBA32Float : MTLPixelFormatRGBA8Unorm)
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
        if (!outputTexture) {
            NSLog(@"Failed to create noise output texture");
            return nullptr;
        }

        // Create parameter buffer. Field order MUST match the MSL
        // NoiseParams struct in the unified compute shader source.
        struct NoiseParams {
            float scale;
            float scaleY;
            float persistence;
            int seed;
            int octaves;
            int noiseType;
            int width;
            int height;
            float offsetX;
            float offsetY;
            int voronoiMode;
            float lacunarity;
            float warp;
            int fractal;
            int tile;
        };

        NoiseParams params;
        params.scale = scale;
        params.scaleY = scaleY;
        params.persistence = persistence;
        params.seed = seed;
        params.octaves = octaves;
        params.noiseType = noiseType;
        params.width = width;
        params.height = height;
        params.offsetX = offsetX;
        params.offsetY = offsetY;
        params.voronoiMode = voronoiMode;
        // #588. Guard lacunarity: a value <= 1 makes higher octaves coarser
        // than the base and the fBM stops converging, so clamp to the classic
        // 2.0 when an out-of-range value arrives. Twin of the HLSL note.
        params.lacunarity = lacunarity > 1.0f ? lacunarity : 2.0f;
        params.warp = warp > 0.0f ? warp : 0.0f;
        params.fractal = fractal;
        params.tile = tile ? 1 : 0;

        // Execute compute shader
        const bool batchMode = (tl_computeBatch != nullptr);
        id<MTLCommandBuffer> cmdBuffer = batchMode
            ? (__bridge id<MTLCommandBuffer>)tl_computeBatch
            : [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_noiseComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:outputTexture atIndex:0];
        pass.Bytes(&params, sizeof(params), 0);

        // Calculate thread group size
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

void* MetalRenderer::BlendTextures(void* baseTexture, void* topTexture, int blendMode, float opacity) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !baseTexture || !topTexture) return nullptr;

        id<MTLTexture> baseTex = (__bridge id<MTLTexture>)baseTexture;
        id<MTLTexture> topTex = (__bridge id<MTLTexture>)topTexture;

        int width = (int)baseTex.width;
        int height = (int)baseTex.height;
        BOOL hasMipmaps = [baseTex mipmapLevelCount] > 1;

        // Create output texture (same size as base, preserve mipmap state)
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MagerieWidestFloatFormat({ baseTex, topTex })
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:hasMipmaps];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
        if (!outputTexture) {
            NSLog(@"Failed to create blend output texture");
            return nullptr;
        }

        // Create parameter buffer
        struct BlendParams {
            int blendMode;
            float opacity;
            int width;
            int height;
        };

        BlendParams params;
        params.blendMode = blendMode;
        params.opacity = fmax(0.0f, fmin(1.0f, opacity));
        params.width = width;
        params.height = height;

        // Execute compute shader
        const bool batchMode = (tl_computeBatch != nullptr);
        id<MTLCommandBuffer> cmdBuffer = batchMode
            ? (__bridge id<MTLCommandBuffer>)tl_computeBatch
            : [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_blendComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:baseTex atIndex:0];
        [encoder setTexture:topTex atIndex:1];
        [encoder setTexture:outputTexture atIndex:2];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (width + threadGroupSize.width - 1) / threadGroupSize.width,
            (height + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        if (hasMipmaps) {
            id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
            [blit generateMipmapsForTexture:outputTexture];
            [blit endEncoding];
        }

        if (!batchMode) { [cmdBuffer commit]; }

        return (__bridge_retained void*)outputTexture;
    }
}

void* MetalRenderer::BlendTexturesMasked(void* baseTexture, void* topTexture, void* maskTexture,
                                          int blendMode, float opacity, int maskMode) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !baseTexture || !topTexture || !maskTexture) return nullptr;

        id<MTLTexture> baseTex = (__bridge id<MTLTexture>)baseTexture;
        id<MTLTexture> topTex = (__bridge id<MTLTexture>)topTexture;
        id<MTLTexture> maskTex = (__bridge id<MTLTexture>)maskTexture;

        int width = (int)baseTex.width;
        int height = (int)baseTex.height;
        BOOL hasMipmaps = [baseTex mipmapLevelCount] > 1;

        // Create output texture (same size as base, preserve mipmap state)
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MagerieWidestFloatFormat({ baseTex, topTex })
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:hasMipmaps];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
        if (!outputTexture) {
            NSLog(@"Failed to create blend masked output texture");
            return nullptr;
        }

        // Create parameter buffer — must match shader's BlendMaskedParams struct
        struct BlendMaskedParams {
            int blendMode;
            float opacity;
            int width;
            int height;
            int maskMode; // 0=clip, 1=alphaLock
            int originX, originY;
            int regionW, regionH;
        };

        BlendMaskedParams params;
        params.blendMode = blendMode;
        params.opacity = fmax(0.0f, fmin(1.0f, opacity));
        params.width = width;
        params.height = height;
        params.maskMode = maskMode;
        params.originX = 0;
        params.originY = 0;
        params.regionW = 0;
        params.regionH = 0;

        // Execute compute shader
        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_blendMaskedComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:baseTex atIndex:0];
        [encoder setTexture:topTex atIndex:1];
        [encoder setTexture:maskTex atIndex:2];
        [encoder setTexture:outputTexture atIndex:3];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (width + threadGroupSize.width - 1) / threadGroupSize.width,
            (height + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        if (hasMipmaps) {
            id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
            [blit generateMipmapsForTexture:outputTexture];
            [blit endEncoding];
        }

        [cmdBuffer commit];

        return (__bridge_retained void*)outputTexture;
    }
}

bool MetalRenderer::BlendTexturesMaskedRegion(void* destTexture, void* topTexture, void* maskTexture,
                                              int blendMode, float opacity, int maskMode,
                                              int regionX, int regionY) {
    @autoreleasepool {
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!commandQueue || !destTexture || !topTexture || !maskTexture) return false;
        if (!_blendMaskedRegionComputePipeline) return false;

        id<MTLTexture> destTex = (__bridge id<MTLTexture>)destTexture;
        id<MTLTexture> topTex = (__bridge id<MTLTexture>)topTexture;
        id<MTLTexture> maskTex = (__bridge id<MTLTexture>)maskTexture;

        // In place needs a writable dest whose format read_write supports,
        // and no mips (the whole-texture path regenerates them). The rect is
        // the top's size and must lie inside dest. Anything else: false, and
        // the caller takes the whole-texture path.
        if (!(destTex.usage & MTLTextureUsageShaderWrite) || [destTex mipmapLevelCount] > 1) return false;
        const MTLPixelFormat fmt = destTex.pixelFormat;
        if (fmt != MTLPixelFormatRGBA8Unorm && !MagerieIsFloatFormat(fmt)) return false;
        const int w = (int)topTex.width, h = (int)topTex.height;
        if ((int)maskTex.width != w || (int)maskTex.height != h) return false;
        if (regionX < 0 || regionY < 0 || w <= 0 || h <= 0 ||
            regionX + w > (int)destTex.width || regionY + h > (int)destTex.height) return false;

        struct BlendMaskedRegionParams {
            int blendMode;
            float opacity;
            int maskMode;
            int originX, originY;
            int regionW, regionH;
        };
        BlendMaskedRegionParams params;
        params.blendMode = blendMode;
        params.opacity = fmax(0.0f, fmin(1.0f, opacity));   // as BlendTexturesMasked clamps it
        params.maskMode = maskMode;
        params.originX = regionX;
        params.originY = regionY;
        params.regionW = w;
        params.regionH = h;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_blendMaskedRegionComputePipeline);
        [encoder setTexture:destTex atIndex:0];
        [encoder setTexture:topTex atIndex:1];
        [encoder setTexture:maskTex atIndex:2];
        pass.Bytes(&params, sizeof(params), 0);
        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake((w + 15) / 16, (h + 15) / 16, 1);
        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];
        [cmdBuffer commit];
        return true;
    }
}

void MetalRenderer::BlendTexturesRegion(void* destTexture, void* baseTexture, void* topTexture,
                                         int blendMode, float opacity,
                                         int regionX, int regionY, int regionW, int regionH) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !destTexture || !baseTexture || !topTexture) return;
        if (!_blendRegionComputePipeline) return;

        id<MTLTexture> destTex = (__bridge id<MTLTexture>)destTexture;
        id<MTLTexture> baseTex = (__bridge id<MTLTexture>)baseTexture;
        id<MTLTexture> topTex = (__bridge id<MTLTexture>)topTexture;

        int texWidth = (int)destTex.width;
        int texHeight = (int)destTex.height;

        // Clamp region to texture bounds
        int minX = std::max(0, regionX);
        int minY = std::max(0, regionY);
        int maxX = std::min(texWidth, regionX + regionW);
        int maxY = std::min(texHeight, regionY + regionH);
        int clampedW = maxX - minX;
        int clampedH = maxY - minY;

        if (clampedW <= 0 || clampedH <= 0) return;

        struct BlendRegionParams {
            int blendMode;
            float opacity;
            int width;
            int height;
            int originX;
            int originY;
        };

        BlendRegionParams params;
        params.blendMode = blendMode;
        params.opacity = fmax(0.0f, fmin(1.0f, opacity));
        params.width = texWidth;
        params.height = texHeight;
        params.originX = minX;
        params.originY = minY;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_blendRegionComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:destTex atIndex:0];
        [encoder setTexture:baseTex atIndex:1];
        [encoder setTexture:topTex atIndex:2];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (clampedW + threadGroupSize.width - 1) / threadGroupSize.width,
            (clampedH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        [cmdBuffer commit];
    }
}

// Public CompositeLayers — validates inputs and dispatches one or
// more batches. For ≤16 layers it's a single call into the kernel
// (forwarded to dispatchCompositeOneBatch). For >16 layers, chunks
// the stack into 16-layer batches (batch 0: layers 0..15; batch K>0:
// previous accumulator + up to 15 new layers). Clipping-mask groups
// must stay within a single batch — if any clip layer's base would
// land in a different batch, returns nullptr so the caller falls back
// to the legacy per-pass loop with its full clip-mask semantics.
void* MetalRenderer::CompositeLayers(const LayerCompositeInput* layers, int layerCount,
                                     int width, int height,
                                     void* destTexture,
                                     const CompositeRegion* region) {
    static constexpr int kMaxLayers = 16;

    if (!layers || layerCount <= 0) return nullptr;
    if (width <= 0 || height <= 0) return nullptr;
    for (int i = 0; i < layerCount; ++i) {
        if (!layers[i].texture) return nullptr;
    }

    // Region requires in-place mode (the un-touched pixels outside the
    // region need a meaningful starting value, which a fresh allocation
    // doesn't provide).
    if (region && !destTexture) return nullptr;

    // Single-batch fast path.
    if (layerCount <= kMaxLayers) {
        return dispatchCompositeOneBatch(layers, layerCount, width, height, destTexture, region);
    }

    // Multi-batch chunked dispatch.
    // Batch 0: layers 0..15.
    // Batch K>0: slot 0 = previous accumulator, slots 1..15 = up to 15 new layers.
    // So total per K batches handles: 16 + 15*(K-1) layers.
    auto batchOf = [](int idx) -> int {
        if (idx < kMaxLayers) return 0;
        return 1 + (idx - kMaxLayers) / (kMaxLayers - 1);
    };

    // Clip-mask safety: a clip layer's base must end up in the same
    // batch. If chunking would split a clip group, we can't represent
    // it through the kernel's local-array binding — bail out and let
    // the caller fall back.
    for (int i = 0; i < layerCount; ++i) {
        if (layers[i].clippingMask
            && layers[i].clipBaseIdx >= 0
            && layers[i].clipBaseIdx < layerCount
            && batchOf(i) != batchOf(layers[i].clipBaseIdx)) {
            return nullptr;
        }
    }

    // Dispatch batch 0: layers 0..15 → fresh temp texture (always full
    // canvas; region clipping only applies on the final write to
    // destTexture so intermediate accumulators have valid pixels
    // everywhere subsequent batches might read).
    void* prev = dispatchCompositeOneBatch(layers, kMaxLayers, width, height,
                                           /*destTexture*/ nullptr, /*region*/ nullptr);
    if (!prev) return nullptr;

    int startIdx = kMaxLayers;
    while (startIdx < layerCount) {
        const int newCount = std::min(kMaxLayers - 1, layerCount - startIdx);
        const bool isFinal = (startIdx + newCount >= layerCount);

        LayerCompositeInput batch[kMaxLayers];
        // Slot 0: previous accumulator. Normal blend at opacity 1.0,
        // not a clip mask. The first-iteration W3C source-over kicks
        // in (acc starts transparent), so this lands `acc = prev`
        // byte-for-byte before the new layers blend on top.
        batch[0].texture      = prev;
        batch[0].opacity      = 1.0f;
        batch[0].blendMode    = 0;
        batch[0].clippingMask = false;
        batch[0].clipBaseIdx  = -1;
        // Slots 1..newCount: new layers, with clipBaseIdx remapped from
        // the original list's index space into the batch's local space.
        for (int i = 0; i < newCount; ++i) {
            batch[1 + i] = layers[startIdx + i];
            if (batch[1 + i].clippingMask && batch[1 + i].clipBaseIdx >= 0) {
                // Original idx → batch-local idx: (orig - startIdx + 1).
                // The safety check above guarantees orig is in this batch.
                batch[1 + i].clipBaseIdx = batch[1 + i].clipBaseIdx - startIdx + 1;
            }
        }

        void* thisDest = isFinal ? destTexture : nullptr;
        // Region clip applies only when writing to the caller's
        // destTexture (the final batch). Intermediate batches always
        // run full-canvas so the next batch's reads have valid data
        // everywhere in the temp accumulator.
        const CompositeRegion* thisRegion = isFinal ? region : nullptr;
        void* next = dispatchCompositeOneBatch(batch, 1 + newCount, width, height, thisDest, thisRegion);
        // We're done with prev — release the retained reference.
        // (For batch 0 + subsequent intermediate batches, prev was a
        // fresh texture we owned. The GPU command buffer keeps its own
        // retain until dispatch completes.)
        CFRelease(prev);
        if (!next) return nullptr;
        prev = next;
        startIdx += newCount;
    }

    return prev;
}

// One-batch dispatch helper. Caller is responsible for validating
// layerCount <= kMaxLayers (16) and ensuring all textures are non-null.
// `region` (nullable) — #215. When non-null the kernel dispatches
// only over the region's pixels; outside-region destTexture bytes are
// untouched. nullptr → full canvas (byte-identical to pre-#215).
void* MetalRenderer::dispatchCompositeOneBatch(const LayerCompositeInput* layers, int layerCount,
                                                int width, int height,
                                                void* destTexture,
                                                const CompositeRegion* region) {
    static constexpr int kMaxLayers = 16;

    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !_compositeLayersComputePipeline) return nullptr;

        // Validate dimensions against the first layer's texture (assume all
        // inputs share size; mismatches are caller error and would produce
        // garbage reads anyway).
        id<MTLTexture> firstTex = (__bridge id<MTLTexture>)layers[0].texture;
        if ((int)firstTex.width != width || (int)firstTex.height != height) {
            return nullptr;
        }

        // Output: either the caller-provided dest texture (in-place
        // mode, #199 step 5 — native paint live-preview path) or a
        // freshly allocated one (allocate mode, JS pipeline path).
        id<MTLTexture> outputTexture = nil;
        const bool inPlace = (destTexture != nullptr);
        if (inPlace) {
            outputTexture = (__bridge id<MTLTexture>)destTexture;
            if ((int)outputTexture.width != width || (int)outputTexture.height != height) {
                return nullptr;
            }
        } else {
            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
            outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) {
                NSLog(@"Failed to create CompositeLayers output texture");
                return nullptr;
            }
        }

        // Pack params struct. The MSL kernel declares a fixed array<>, 16
        // wide; fill unused slots with safe defaults so the cap doesn't
        // surface as undefined behaviour.
        struct CompositeLayersLayerParam {
            float opacity;
            int   blendMode;
            int   clippingMask;
            int   clipBaseIdx;
        };
        struct CompositeLayersParams {
            int layerCount;
            int width;
            int height;
            int _pad;
            int regionX;
            int regionY;
            int regionW;
            int regionH;
            CompositeLayersLayerParam layers[kMaxLayers];
        };

        // Resolve region. Null → full canvas. Clamp the region to canvas
        // bounds; an empty post-clamp region is a no-op (caller didn't
        // overlap anything to update).
        int regionX = 0, regionY = 0;
        int regionW = width, regionH = height;
        if (region) {
            regionX = std::max(0, region->x);
            regionY = std::max(0, region->y);
            const int rxEnd = std::min(width,  region->x + region->w);
            const int ryEnd = std::min(height, region->y + region->h);
            regionW = std::max(0, rxEnd - regionX);
            regionH = std::max(0, ryEnd - regionY);
            if (regionW == 0 || regionH == 0) {
                // Nothing to do; in-place mode means destTexture stays
                // untouched. Return destTexture verbatim so the caller's
                // contract (non-null → success) holds.
                return destTexture;
            }
        }

        CompositeLayersParams params{};
        params.layerCount = layerCount;
        params.width = width;
        params.height = height;
        params._pad = 0;
        params.regionX = regionX;
        params.regionY = regionY;
        params.regionW = regionW;
        params.regionH = regionH;
        for (int i = 0; i < kMaxLayers; ++i) {
            if (i < layerCount) {
                params.layers[i].opacity      = fmax(0.0f, fmin(1.0f, layers[i].opacity));
                params.layers[i].blendMode    = layers[i].blendMode;
                params.layers[i].clippingMask = layers[i].clippingMask ? 1 : 0;
                params.layers[i].clipBaseIdx  = layers[i].clipBaseIdx;
            } else {
                params.layers[i].opacity      = 0.0f;
                params.layers[i].blendMode    = 0;
                params.layers[i].clippingMask = 0;
                params.layers[i].clipBaseIdx  = -1;
            }
        }

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline =
            (__bridge id<MTLComputePipelineState>)_compositeLayersComputePipeline;
        pass.Pipeline(pipeline);

        // Output at texture index 0; layer array at indices 1..16. Unused
        // slots are bound to the first layer's texture so the array<>
        // binding is fully populated (the kernel's loop bound prevents
        // reads past layerCount, but Metal requires every slot bound).
        [encoder setTexture:outputTexture atIndex:0];
        for (int i = 0; i < kMaxLayers; ++i) {
            id<MTLTexture> tex = (i < layerCount)
                ? (__bridge id<MTLTexture>)layers[i].texture
                : firstTex;
            [encoder setTexture:tex atIndex:(NSUInteger)(1 + i)];
        }

        pass.Bytes(&params, sizeof(params), 0);

        // Dispatch grid covers the region only (gid is region-local
        // inside the kernel). Full-canvas mode resolved regionW/H to
        // width/height above, so this matches the pre-#215 grid size
        // when region == nullptr.
        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (regionW + threadGroupSize.width  - 1) / threadGroupSize.width,
            (regionH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        [cmdBuffer commit];

        // In-place mode: caller owns the dest texture; return as a
        // non-retained pointer that equals the input. Allocate mode:
        // transfer ownership to the caller via __bridge_retained.
        if (inPlace) {
            return destTexture;
        }
        return (__bridge_retained void*)outputTexture;
    }
}

// Blit primitives (Phase 5 — lasso pixel translation)
//
// All three are in-place ops on `destTexture`; src can be a different size
// than dest. The dispatched grid size is the (clamped) blit dimensions, so
// off-canvas portions of the src and dst rects are silently dropped.

namespace {
struct MetalBlitParams {
    int32_t dstX, dstY;
    int32_t srcX, srcY;
    int32_t w, h;
    int32_t blendMode;
    float opacity;
};
struct MetalBlitAffineParams {
    int32_t dstX, dstY;
    int32_t dstW, dstH;
    int32_t srcW, srcH;
    float centreX, centreY;
    // Per-axis sampling rates (src px / dst px). Uniform callers pass
    // the same value twice; non-uniform corner-drag commits pass
    // distinct scaleX and scaleY for stretched output.
    float scaleX;
    float scaleY;
    float rotation;
    int32_t blendMode;
    float opacity;
    int32_t useClip;
};
} // anonymous namespace

// Clamp one blit rect to both textures (dst first, then src, carrying the
// offset across). False when nothing is left to copy. Shared by BlitTexture
// and BlitTextureRects so the two can never clip differently.
static bool ClampBlitRect(int destW, int destH, int srcWFull, int srcHFull,
                          int dstX, int dstY, int srcX, int srcY, int w, int h,
                          int blendMode, float opacity, MetalBlitParams& params) {
    int dstClampMinX = std::max(0, dstX);
    int dstClampMinY = std::max(0, dstY);
    int srcShiftX = dstClampMinX - dstX;
    int srcShiftY = dstClampMinY - dstY;
    int srcClampMinX = std::max(0, srcX + srcShiftX);
    int srcClampMinY = std::max(0, srcY + srcShiftY);
    int dstShiftX = srcClampMinX - (srcX + srcShiftX);
    int dstShiftY = srcClampMinY - (srcY + srcShiftY);
    int finalDstX = dstClampMinX + dstShiftX;
    int finalDstY = dstClampMinY + dstShiftY;
    int finalW = std::min({w - srcShiftX - dstShiftX, destW - finalDstX, srcWFull - srcClampMinX});
    int finalH = std::min({h - srcShiftY - dstShiftY, destH - finalDstY, srcHFull - srcClampMinY});
    if (finalW <= 0 || finalH <= 0) return false;
    params.dstX = finalDstX;
    params.dstY = finalDstY;
    params.srcX = srcClampMinX;
    params.srcY = srcClampMinY;
    params.w = finalW;
    params.h = finalH;
    params.blendMode = blendMode;
    params.opacity = fmaxf(0.0f, fminf(1.0f, opacity));
    return true;
}

void MetalRenderer::BlitTextureRects(void* destTexture, void* srcTexture,
                                       const BlitRect* rects, int count,
                                       int blendMode, float opacity) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !destTexture || !srcTexture || !rects || count <= 0) return;
        if (!_blitTextureComputePipeline) return;

        id<MTLTexture> destTex = (__bridge id<MTLTexture>)destTexture;
        id<MTLTexture> srcTex = (__bridge id<MTLTexture>)srcTexture;
        const int destW = (int)destTex.width, destH = (int)destTex.height;
        const int srcW = (int)srcTex.width, srcH = (int)srcTex.height;

        // One command buffer and one encoder for every rect. Dispatches in
        // one compute encoder run in order with the default (serial)
        // dispatch type, so overlapping rects land as a BlitTexture loop
        // would leave them.
        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_blitTextureComputePipeline);
        [encoder setTexture:destTex atIndex:0];
        [encoder setTexture:srcTex atIndex:1];
        const MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        for (int i = 0; i < count; i++) {
            const BlitRect& r = rects[i];
            MetalBlitParams params;
            if (!ClampBlitRect(destW, destH, srcW, srcH, r.dstX, r.dstY, r.srcX, r.srcY,
                               r.w, r.h, blendMode, opacity, params)) continue;
            pass.Bytes(&params, sizeof(params), 0);
            pass.Dispatch(MTLSizeMake((params.w + 15) / 16, (params.h + 15) / 16, 1), threadGroupSize);
        }
        [encoder endEncoding];
        [cmdBuffer commit];
    }
}

void MetalRenderer::BlitTexture(void* destTexture, void* srcTexture,
                                  int dstX, int dstY, int srcX, int srcY,
                                  int w, int h,
                                  int blendMode, float opacity) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !destTexture || !srcTexture) return;
        if (!_blitTextureComputePipeline) return;

        id<MTLTexture> destTex = (__bridge id<MTLTexture>)destTexture;
        id<MTLTexture> srcTex = (__bridge id<MTLTexture>)srcTexture;
        int destW = (int)destTex.width;
        int destH = (int)destTex.height;
        int srcWFull = (int)srcTex.width;
        int srcHFull = (int)srcTex.height;

        // Clamp the dst rect to dest bounds, applying the same offset to
        // the src coords. Then clamp the src rect to src bounds the same way.
        MetalBlitParams params;
        if (!ClampBlitRect(destW, destH, srcWFull, srcHFull, dstX, dstY, srcX, srcY,
                           w, h, blendMode, opacity, params)) return;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_blitTextureComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:destTex atIndex:0];
        [encoder setTexture:srcTex atIndex:1];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (params.w + threadGroupSize.width - 1) / threadGroupSize.width,
            (params.h + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );
        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];
        [cmdBuffer commit];
    }
}

void MetalRenderer::BlitTextureMasked(void* destTexture, void* srcTexture, void* maskTexture,
                                        int dstX, int dstY, int srcX, int srcY,
                                        int w, int h,
                                        int blendMode, float opacity) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !destTexture || !srcTexture || !maskTexture) return;
        if (!_blitTextureMaskedComputePipeline) return;

        id<MTLTexture> destTex = (__bridge id<MTLTexture>)destTexture;
        id<MTLTexture> srcTex = (__bridge id<MTLTexture>)srcTexture;
        id<MTLTexture> maskTex = (__bridge id<MTLTexture>)maskTexture;
        int destW = (int)destTex.width;
        int destH = (int)destTex.height;
        int srcWFull = (int)srcTex.width;
        int srcHFull = (int)srcTex.height;

        int dstClampMinX = std::max(0, dstX);
        int dstClampMinY = std::max(0, dstY);
        int srcShiftX = dstClampMinX - dstX;
        int srcShiftY = dstClampMinY - dstY;
        int srcClampMinX = std::max(0, srcX + srcShiftX);
        int srcClampMinY = std::max(0, srcY + srcShiftY);
        int dstShiftX = srcClampMinX - (srcX + srcShiftX);
        int dstShiftY = srcClampMinY - (srcY + srcShiftY);
        int finalDstX = dstClampMinX + dstShiftX;
        int finalDstY = dstClampMinY + dstShiftY;
        int finalSrcX = srcClampMinX;
        int finalSrcY = srcClampMinY;
        int finalW = std::min({w - srcShiftX - dstShiftX, destW - finalDstX, srcWFull - finalSrcX});
        int finalH = std::min({h - srcShiftY - dstShiftY, destH - finalDstY, srcHFull - finalSrcY});
        if (finalW <= 0 || finalH <= 0) return;

        MetalBlitParams params;
        params.dstX = finalDstX;
        params.dstY = finalDstY;
        params.srcX = finalSrcX;
        params.srcY = finalSrcY;
        params.w = finalW;
        params.h = finalH;
        params.blendMode = blendMode;
        params.opacity = fmaxf(0.0f, fminf(1.0f, opacity));

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_blitTextureMaskedComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:destTex atIndex:0];
        [encoder setTexture:srcTex atIndex:1];
        [encoder setTexture:maskTex atIndex:2];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (finalW + threadGroupSize.width - 1) / threadGroupSize.width,
            (finalH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );
        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];
        [cmdBuffer commit];
    }
}

void MetalRenderer::BlitTextureAffine(void* destTexture, void* srcTexture,
                                        int dstX, int dstY, int dstW, int dstH,
                                        float scaleX, float scaleY, float rotation,
                                        int blendMode, float opacity) {
    BlitTextureAffineClipped(destTexture, srcTexture, nullptr, dstX, dstY, dstW, dstH,
                             scaleX, scaleY, rotation, blendMode, opacity);
}

bool MetalRenderer::BlitTextureAffineClipped(void* destTexture, void* srcTexture, void* clipTexture,
                                               int dstX, int dstY, int dstW, int dstH,
                                               float scaleX, float scaleY, float rotation,
                                               int blendMode, float opacity) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !destTexture || !srcTexture) return false;
        if (!_blitTextureAffineComputePipeline) return false;

        id<MTLTexture> destTex = (__bridge id<MTLTexture>)destTexture;
        id<MTLTexture> srcTex = (__bridge id<MTLTexture>)srcTexture;
        id<MTLTexture> clipTex = (__bridge id<MTLTexture>)clipTexture;
        int destW = (int)destTex.width;
        int destH = (int)destTex.height;
        if (clipTex && ((int)clipTex.width != destW || (int)clipTex.height != destH)) return false;

        // Capture the LOGICAL rect centre BEFORE clamping. The shader
        // pivots affine sampling around this point in dest texture coords —
        // it must stay at the unclamped centre or sampling drifts when the
        // rect overflows dest bounds (this was a real bug that off-set
        // commits when source/dest had different display sizes).
        float centreX = (float)dstX + (float)dstW * 0.5f;
        float centreY = (float)dstY + (float)dstH * 0.5f;

        // Clamp dst rect to dest bounds. The shader handles per-pixel src
        // sampling clamps internally (transparent outside src UV [0,1]).
        int dstClampMinX = std::max(0, dstX);
        int dstClampMinY = std::max(0, dstY);
        int dstClampMaxX = std::min(destW, dstX + dstW);
        int dstClampMaxY = std::min(destH, dstY + dstH);
        int finalDstW = dstClampMaxX - dstClampMinX;
        int finalDstH = dstClampMaxY - dstClampMinY;
        if (finalDstW <= 0 || finalDstH <= 0) return true;

        MetalBlitAffineParams params;
        params.dstX = dstClampMinX;
        params.dstY = dstClampMinY;
        params.dstW = finalDstW;
        params.dstH = finalDstH;
        params.srcW = (int)srcTex.width;
        params.srcH = (int)srcTex.height;
        params.centreX = centreX;
        params.centreY = centreY;
        params.scaleX = scaleX;
        params.scaleY = scaleY;
        params.rotation = rotation;
        params.blendMode = blendMode;
        params.opacity = fmaxf(0.0f, fminf(1.0f, opacity));
        params.useClip = clipTex ? 1 : 0;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_blitTextureAffineComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:destTex atIndex:0];
        [encoder setTexture:srcTex atIndex:1];
        [encoder setTexture:(clipTex ? clipTex : srcTex) atIndex:2];   // unread without a clip
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (finalDstW + threadGroupSize.width - 1) / threadGroupSize.width,
            (finalDstH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );
        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];
        [cmdBuffer commit];
        return true;
    }
}

// DrawCanvas2D — native Canvas2D display-list replay (#348), CoreGraphics
// backend. Symmetric with D2DRenderer::DrawCanvas2D (the reference impl):
// decode the [opcode, ...args] stream into a premultiplied-RGBA8
// CGBitmapContext in one pass, then upload the result to the target Metal
// texture via replaceRegion. Zero intermediate textures; the only readback is
// each DRAW_IMAGE source (CG needs a CGImage) plus one queue drain before the
// upload so a freshly created target's blank-fill can't race the CPU write.
//
// Coordinate model: the target texture and the canvas recipe are both
// top-left-origin / y-down; CoreGraphics is bottom-left / y-up. The bitmap
// context gets a one-time flip (translate(0,h) + scale(1,-1)) as its
// PERSISTENT CTM, and every draw bakes the live canvas matrix `cur.m` either
// into the CGPath (clip) or via a transient ConcatCTM (fills / strokes /
// image / text / gradient). The persistent CTM therefore never drifts, so a
// clip set under it stays in device space and survives later transform
// changes -- matching the D2D PushLayer/maskTransform contract. Canvas
// save/restore map onto CGContextSaveGState/RestoreGState so clips pop with
// their owning save().
namespace {

// Mirror of js/src/canvas2d/commandList.ts `Op` — FROZEN wire values.
enum MtlCanvas2DOpCode {
    MC2D_SAVE = 0, MC2D_RESTORE = 1, MC2D_SET_TRANSFORM = 2, MC2D_TRANSFORM = 3,
    MC2D_SET_FILL_COLOR = 4, MC2D_SET_STROKE_COLOR = 5, MC2D_SET_GLOBAL_ALPHA = 6,
    MC2D_SET_BLEND_MODE = 7, MC2D_SET_LINE_WIDTH = 8, MC2D_SET_LINE_CAP = 9,
    MC2D_SET_LINE_JOIN = 10, MC2D_SET_MITER_LIMIT = 11, MC2D_SET_LINE_DASH = 12,
    MC2D_SET_LINE_DASH_OFFSET = 13, MC2D_FILL_RECT = 14, MC2D_CLEAR_RECT = 15,
    MC2D_STROKE_RECT = 16, MC2D_BEGIN_PATH = 17, MC2D_CLOSE_PATH = 18, MC2D_MOVE_TO = 19,
    MC2D_LINE_TO = 20, MC2D_RECT = 21, MC2D_ARC = 22, MC2D_ARC_TO = 23, MC2D_QUAD_TO = 24,
    MC2D_CUBIC_TO = 25, MC2D_ELLIPSE = 26, MC2D_FILL = 27, MC2D_STROKE = 28, MC2D_CLIP = 29,
    MC2D_DRAW_IMAGE = 30, MC2D_SET_FILL_GRADIENT = 31, MC2D_SET_STROKE_GRADIENT = 32,
    MC2D_SET_FONT = 33, MC2D_FILL_TEXT = 34, MC2D_STROKE_TEXT = 35,
};

// Numeric arity per opcode (mirrors D2DRenderer's Canvas2DFixedArity). -1 ==
// unknown (stop decoding); negative sentinels are variable, resolved by the
// caller off the first arg.
int MtlCanvas2DFixedArity(int op) {
    switch (op) {
        case MC2D_SAVE: case MC2D_RESTORE: case MC2D_BEGIN_PATH:
        case MC2D_CLOSE_PATH: case MC2D_STROKE: return 0;
        case MC2D_SET_GLOBAL_ALPHA: case MC2D_SET_BLEND_MODE: case MC2D_SET_LINE_WIDTH:
        case MC2D_SET_LINE_CAP: case MC2D_SET_LINE_JOIN: case MC2D_SET_MITER_LIMIT:
        case MC2D_SET_LINE_DASH_OFFSET: case MC2D_FILL: case MC2D_CLIP: return 1;
        case MC2D_MOVE_TO: case MC2D_LINE_TO: return 2;
        case MC2D_SET_FILL_COLOR: case MC2D_SET_STROKE_COLOR:
        case MC2D_FILL_RECT: case MC2D_CLEAR_RECT: case MC2D_STROKE_RECT:
        case MC2D_RECT: case MC2D_QUAD_TO: return 4;
        case MC2D_ARC_TO: return 5;
        case MC2D_SET_TRANSFORM: case MC2D_TRANSFORM: case MC2D_ARC: case MC2D_CUBIC_TO: return 6;
        case MC2D_ELLIPSE: return 8;
        case MC2D_DRAW_IMAGE: return 9;
        case MC2D_SET_LINE_DASH: return -2;  // variable: 1 + args[0]
        case MC2D_SET_FILL_GRADIENT: case MC2D_SET_STROKE_GRADIENT: return -3;  // 8 + 5*args[7]
        case MC2D_SET_FONT: return -4;  // 1 + args[0] (UTF-16 chars)
        case MC2D_FILL_TEXT: case MC2D_STROKE_TEXT: return -5;  // 4 + args[0]
        default: return -1;
    }
}

// Canvas globalCompositeOperation -> CG blend. Only source-over (0) and
// lighter/add (4) reach the backend; the recorder flags the rich W3C modes
// for the lowering fallback, so they never appear here.
CGBlendMode MtlCanvas2DBlend(int blend) {
    return blend == 4 ? kCGBlendModePlusLighter : kCGBlendModeNormal;
}
CGLineCap MtlCanvas2DCap(int c) {
    return c == 1 ? kCGLineCapRound : c == 2 ? kCGLineCapSquare : kCGLineCapButt;
}
CGLineJoin MtlCanvas2DJoin(int j) {
    return j == 1 ? kCGLineJoinRound : j == 2 ? kCGLineJoinBevel : kCGLineJoinMiter;
}

// One path figure: a polyline (the recorder flattens curves to line segments)
// plus a closed flag.
struct MtlC2DFigure {
    std::vector<CGPoint> pts;
    bool closed = false;
};

// Build a CGPath from line-only figures. `forceClose` closes every figure
// (fill / clip semantics); `m` (optional) is baked into the coordinates so
// the caller can clip under the identity-ish flip CTM without a ConcatCTM.
CGPathRef MtlBuildCanvas2DPath(const std::vector<MtlC2DFigure>& figs,
                                bool forceClose, const CGAffineTransform* m) {
    CGMutablePathRef p = CGPathCreateMutable();
    for (const auto& fig : figs) {
        if (fig.pts.size() < 2) continue;
        CGPathMoveToPoint(p, m, fig.pts[0].x, fig.pts[0].y);
        for (size_t k = 1; k < fig.pts.size(); ++k) {
            CGPathAddLineToPoint(p, m, fig.pts[k].x, fig.pts[k].y);
        }
        if (fig.closed || forceClose) CGPathCloseSubpath(p);
    }
    return p;
}

// Decode `count` UTF-16 code units (one per double) into an NSString.
NSString* MtlDecodeCanvas2DString(const double* chars, int count) {
    if (count <= 0) return @"";
    std::vector<unichar> units;
    units.reserve(static_cast<size_t>(count));
    for (int k = 0; k < count; ++k) {
        units.push_back(static_cast<unichar>(static_cast<unsigned>(chars[k]) & 0xFFFFu));
    }
    return [NSString stringWithCharacters:units.data() length:units.size()];
}

// Parsed Canvas2D font shorthand ("[italic] [bold] <size>px <family>").
struct MtlCanvas2DFont {
    CGFloat size = 10.0;
    std::string family = "sans-serif";
    bool bold = false;
    bool italic = false;
};

MtlCanvas2DFont MtlParseCanvas2DFont(const std::string& font) {
    MtlCanvas2DFont f;
    const size_t px = font.find("px");
    if (px != std::string::npos) {
        size_t start = px;
        while (start > 0) {
            const char c = font[start - 1];
            if ((c >= '0' && c <= '9') || c == '.') start--; else break;
        }
        if (start < px) {
            try { f.size = std::stof(font.substr(start, px - start)); } catch (...) {}
        }
    }
    if (font.find("bold") != std::string::npos) f.bold = true;
    if (font.find("italic") != std::string::npos) f.italic = true;
    if (px != std::string::npos) {
        size_t fam = font.find_first_not_of(' ', px + 2);
        if (fam != std::string::npos) {
            std::string family = font.substr(fam);
            const size_t comma = family.find(',');
            if (comma != std::string::npos) family = family.substr(0, comma);
            while (!family.empty() && (family.back() == ' ' || family.back() == '"' || family.back() == '\'')) family.pop_back();
            while (!family.empty() && (family.front() == ' ' || family.front() == '"' || family.front() == '\'')) family.erase(family.begin());
            if (!family.empty()) f.family = family;
        }
    }
    if (f.size <= 0.0) f.size = 10.0;
    return f;
}

// Build a CTFont from the parsed shorthand (caller owns the returned ref).
CTFontRef MtlCreateCanvas2DCTFont(const MtlCanvas2DFont& f) {
    CTFontRef base = nullptr;
    if (f.family == "sans-serif" || f.family.empty()) {
        base = CTFontCreateWithName(CFSTR("Helvetica"), f.size, nullptr);
    } else if (f.family == "serif") {
        base = CTFontCreateWithName(CFSTR("Times"), f.size, nullptr);
    } else if (f.family == "monospace") {
        base = CTFontCreateWithName(CFSTR("Menlo"), f.size, nullptr);
    } else {
        NSString* fam = [NSString stringWithUTF8String:f.family.c_str()];
        base = CTFontCreateWithName((__bridge CFStringRef)fam, f.size, nullptr);
    }
    if (!base) base = CTFontCreateWithName(CFSTR("Helvetica"), f.size, nullptr);
    CTFontSymbolicTraits want = 0;
    if (f.bold) want |= kCTFontBoldTrait;
    if (f.italic) want |= kCTFontItalicTrait;
    if (want && base) {
        CTFontRef styled = CTFontCreateCopyWithSymbolicTraits(base, f.size, nullptr, want, want);
        if (styled) { CFRelease(base); base = styled; }
    }
    return base;
}

// Draw a linear/radial gradient into the current clip. Conic is handled as a
// solid first-stop at set time (CG has no public conic gradient), so only
// kind 0/1 reach here. Points are in user space (the caller has the live
// transform concatenated into the CTM). p layout matches the recorder:
// linear = x0,y0,x1,y1; radial = x0,y0,r0,x1,y1,r1.
void MtlDrawCanvas2DGradient(CGContextRef cg, CGGradientRef g, int kind, const CGFloat* p) {
    const CGGradientDrawingOptions ext =
        kCGGradientDrawsBeforeStartLocation | kCGGradientDrawsAfterEndLocation;
    if (kind == 1) {
        CGContextDrawRadialGradient(cg, g, CGPointMake(p[0], p[1]), p[2],
                                    CGPointMake(p[3], p[4]), p[5], ext);
    } else {
        CGContextDrawLinearGradient(cg, g, CGPointMake(p[0], p[1]),
                                    CGPointMake(p[2], p[3]), ext);
    }
}

}  // namespace

void MetalRenderer::DrawCanvas2D(void* targetTexture, int /*width*/, int /*height*/,
                                  float pixelRatio,
                                  const double* ops, size_t opCount,
                                  void* const* srcTextures, size_t srcCount) {
    @autoreleasepool {
        if (!targetTexture || !ops || opCount == 0) return;
        id<MTLTexture> target = (__bridge id<MTLTexture>)targetTexture;
        const int bw = static_cast<int>(target.width);
        const int bh = static_cast<int>(target.height);
        if (bw <= 0 || bh <= 0) return;

        // Premultiplied-RGBA8 bitmap matching MTLPixelFormatRGBA8Unorm. calloc
        // zeroes it -> fully transparent (Renderer2D always hands us a freshly
        // cleared target, so this matches "composite onto transparent").
        const size_t bytesPerRow = static_cast<size_t>(bw) * 4u;
        std::vector<uint8_t> buffer(static_cast<size_t>(bh) * bytesPerRow, 0);
        CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
        CGContextRef cg = CGBitmapContextCreate(buffer.data(), bw, bh, 8, bytesPerRow,
                                                space, kCGImageAlphaPremultipliedLast);
        if (!cg) { CGColorSpaceRelease(space); return; }

        // One-time flip: CG is y-up bottom-left; canvas + texture are y-down
        // top-left. This is the PERSISTENT CTM; cur.m is baked per-op on top.
        CGContextTranslateCTM(cg, 0, bh);
        CGContextScaleCTM(cg, 1, -1);

        const CGAffineTransform base = CGAffineTransformMakeScale(pixelRatio, pixelRatio);

        struct C2DState {
            CGAffineTransform m;
            CGFloat fill[4];          // straight RGBA 0..1
            CGFloat stroke[4];
            CGFloat alpha;
            int blend;
            CGFloat lineWidth;
            int lineCap;
            int lineJoin;
            CGFloat miterLimit;
            // nullptr = solid; else a gradient owned by `gradients` (alive for
            // the whole call, so copying the raw pointer through save/restore
            // is safe).
            CGGradientRef fillGradient;
            int fillGradKind;
            CGFloat fillGradP[6];
            CGGradientRef strokeGradient;
            int strokeGradKind;
            CGFloat strokeGradP[6];
            MtlCanvas2DFont font;
        };
        C2DState cur{ base, {0, 0, 0, 1}, {0, 0, 0, 1}, 1.0, 0, 1.0, 0, 0, 10.0,
                      nullptr, 0, {0}, nullptr, 0, {0}, MtlCanvas2DFont{} };
        std::vector<C2DState> stack;

        std::vector<MtlC2DFigure> figures;          // current path (polylines)
        std::vector<CGGradientRef> gradients;       // owned; released at the end

        // Parse one inline SET_*_GRADIENT record (`a` points at `kind`; `avail`
        // is the args remaining). Returns the gradient (caller takes ownership
        // via `gradients`) for linear/radial, or null for conic / malformed —
        // in which case `*solidOut` receives the first-stop colour for the
        // solid fallback. kindOut/paramsOut carry the placement.
        auto buildGradient = [&](const double* a, size_t avail, int* kindOut,
                                 CGFloat paramsOut[6], CGFloat solidOut[4]) -> CGGradientRef {
            if (avail < 8) return nullptr;
            const int kind = static_cast<int>(a[0]);
            int stopCount = static_cast<int>(a[7]);
            if (stopCount < 1) return nullptr;
            std::vector<CGFloat> comps;
            std::vector<CGFloat> locs;
            comps.reserve(static_cast<size_t>(stopCount) * 4u);
            locs.reserve(static_cast<size_t>(stopCount));
            for (int s = 0; s < stopCount; ++s) {
                const size_t b = 8 + static_cast<size_t>(s) * 5u;
                if (b + 5 > avail) break;
                locs.push_back(static_cast<CGFloat>(a[b]));
                comps.push_back(static_cast<CGFloat>(a[b + 1]));
                comps.push_back(static_cast<CGFloat>(a[b + 2]));
                comps.push_back(static_cast<CGFloat>(a[b + 3]));
                comps.push_back(static_cast<CGFloat>(a[b + 4]));
            }
            if (locs.empty()) return nullptr;
            solidOut[0] = comps[0]; solidOut[1] = comps[1];
            solidOut[2] = comps[2]; solidOut[3] = comps[3];
            *kindOut = kind;
            for (int k = 0; k < 6; ++k) paramsOut[k] = static_cast<CGFloat>(a[1 + k]);
            if (kind == 2) return nullptr;  // conic: solid first-stop fallback
            if (locs.size() < 2) {          // CG needs >= 2 stops
                locs.push_back(locs[0]);
                comps.push_back(comps[0]); comps.push_back(comps[1]);
                comps.push_back(comps[2]); comps.push_back(comps[3]);
            }
            CGGradientRef g = CGGradientCreateWithColorComponents(
                space, comps.data(), locs.data(), locs.size());
            if (g) gradients.push_back(g);
            return g;
        };

        size_t i = 0;
        while (i < opCount) {
            const int op = static_cast<int>(ops[i++]);
            const double* a = ops + i;
            int arity = MtlCanvas2DFixedArity(op);
            if (arity == -1) break;                              // unknown opcode: stop
            if (arity == -2) arity = 1 + (i < opCount ? static_cast<int>(a[0]) : 0);  // SET_LINE_DASH
            if (arity == -3) {                                   // SET_*_GRADIENT
                const int sc = (i + 7 < opCount) ? static_cast<int>(a[7]) : 0;
                arity = 8 + 5 * (sc > 0 ? sc : 0);
            }
            if (arity == -4) arity = 1 + (i < opCount ? static_cast<int>(a[0]) : 0);  // SET_FONT
            if (arity == -5) arity = 4 + (i < opCount ? static_cast<int>(a[0]) : 0);  // *_TEXT
            if (i + static_cast<size_t>(arity) > opCount) break; // truncated record
            i += static_cast<size_t>(arity);

            switch (op) {
                case MC2D_SAVE:
                    stack.push_back(cur);
                    CGContextSaveGState(cg);
                    break;
                case MC2D_RESTORE:
                    if (!stack.empty()) {
                        cur = stack.back();
                        stack.pop_back();
                        CGContextRestoreGState(cg);  // pops clips set since save()
                    }
                    break;
                case MC2D_SET_TRANSFORM: {
                    CGAffineTransform u = CGAffineTransformMake(a[0], a[1], a[2], a[3], a[4], a[5]);
                    cur.m = CGAffineTransformConcat(u, base);   // u first, then base
                    break;
                }
                case MC2D_TRANSFORM: {
                    CGAffineTransform u = CGAffineTransformMake(a[0], a[1], a[2], a[3], a[4], a[5]);
                    cur.m = CGAffineTransformConcat(u, cur.m);  // innermost
                    break;
                }
                case MC2D_SET_FILL_COLOR:
                    cur.fill[0] = a[0]; cur.fill[1] = a[1]; cur.fill[2] = a[2]; cur.fill[3] = a[3];
                    cur.fillGradient = nullptr;
                    break;
                case MC2D_SET_STROKE_COLOR:
                    cur.stroke[0] = a[0]; cur.stroke[1] = a[1]; cur.stroke[2] = a[2]; cur.stroke[3] = a[3];
                    cur.strokeGradient = nullptr;
                    break;
                case MC2D_SET_FILL_GRADIENT: {
                    int kind = 0; CGFloat pp[6] = {0}; CGFloat solid[4] = {0, 0, 0, 1};
                    CGGradientRef g = buildGradient(a, static_cast<size_t>(arity), &kind, pp, solid);
                    if (g) {
                        cur.fillGradient = g; cur.fillGradKind = kind;
                        for (int k = 0; k < 6; ++k) cur.fillGradP[k] = pp[k];
                    } else {  // conic / malformed -> solid first stop
                        for (int k = 0; k < 4; ++k) cur.fill[k] = solid[k];
                        cur.fillGradient = nullptr;
                    }
                    break;
                }
                case MC2D_SET_STROKE_GRADIENT: {
                    int kind = 0; CGFloat pp[6] = {0}; CGFloat solid[4] = {0, 0, 0, 1};
                    CGGradientRef g = buildGradient(a, static_cast<size_t>(arity), &kind, pp, solid);
                    if (g) {
                        cur.strokeGradient = g; cur.strokeGradKind = kind;
                        for (int k = 0; k < 6; ++k) cur.strokeGradP[k] = pp[k];
                    } else {
                        for (int k = 0; k < 4; ++k) cur.stroke[k] = solid[k];
                        cur.strokeGradient = nullptr;
                    }
                    break;
                }
                case MC2D_SET_GLOBAL_ALPHA: cur.alpha = a[0]; break;
                case MC2D_SET_BLEND_MODE: cur.blend = static_cast<int>(a[0]); break;
                case MC2D_SET_LINE_WIDTH: cur.lineWidth = a[0]; break;
                case MC2D_SET_LINE_CAP: cur.lineCap = static_cast<int>(a[0]); break;
                case MC2D_SET_LINE_JOIN: cur.lineJoin = static_cast<int>(a[0]); break;
                case MC2D_SET_MITER_LIMIT: cur.miterLimit = a[0]; break;
                case MC2D_FILL_RECT: {
                    const CGRect r = CGRectMake(a[0], a[1], a[2], a[3]);
                    CGContextSaveGState(cg);
                    CGContextConcatCTM(cg, cur.m);
                    CGContextSetBlendMode(cg, MtlCanvas2DBlend(cur.blend));
                    if (cur.fillGradient) {
                        CGContextAddRect(cg, r);
                        CGContextClip(cg);
                        CGContextSetAlpha(cg, cur.alpha);
                        MtlDrawCanvas2DGradient(cg, cur.fillGradient, cur.fillGradKind, cur.fillGradP);
                    } else {
                        CGContextSetRGBFillColor(cg, cur.fill[0], cur.fill[1], cur.fill[2], cur.fill[3] * cur.alpha);
                        CGContextFillRect(cg, r);
                    }
                    CGContextRestoreGState(cg);
                    break;
                }
                case MC2D_CLEAR_RECT: {
                    CGContextSaveGState(cg);
                    CGContextConcatCTM(cg, cur.m);
                    CGContextClearRect(cg, CGRectMake(a[0], a[1], a[2], a[3]));
                    CGContextRestoreGState(cg);
                    break;
                }
                case MC2D_DRAW_IMAGE: {
                    const int refIdx = static_cast<int>(a[0]);
                    if (refIdx < 0 || static_cast<size_t>(refIdx) >= srcCount || !srcTextures[refIdx]) break;
                    id<MTLTexture> srcTex = (__bridge id<MTLTexture>)srcTextures[refIdx];
                    const int stw = static_cast<int>(srcTex.width);
                    const int sth = static_cast<int>(srcTex.height);
                    if (stw <= 0 || sth <= 0) break;
                    std::vector<uint8_t> srcBytes(static_cast<size_t>(stw) * sth * 4u);
                    if (!ReadTextureData(srcTextures[refIdx], stw, sth, srcBytes.data())) break;
                    CFDataRef cfData = CFDataCreate(nullptr, srcBytes.data(),
                                                    static_cast<CFIndex>(srcBytes.size()));
                    CGDataProviderRef provider = cfData ? CGDataProviderCreateWithCFData(cfData) : nullptr;
                    CGImageRef img = provider ? CGImageCreate(
                        stw, sth, 8, 32, static_cast<size_t>(stw) * 4u, space,
                        kCGImageAlphaPremultipliedLast, provider, nullptr, false,
                        kCGRenderingIntentDefault) : nullptr;
                    if (img) {
                        const CGFloat sx = a[1], sy = a[2], sw = a[3], sh = a[4];
                        const CGFloat dx = a[5], dy = a[6], dw = a[7], dh = a[8];
                        CGImageRef draw = img;
                        bool cropped = false;
                        if (sx != 0 || sy != 0 || sw != stw || sh != sth) {
                            CGImageRef sub = CGImageCreateWithImageInRect(img, CGRectMake(sx, sy, sw, sh));
                            if (sub) { draw = sub; cropped = true; }
                        }
                        CGContextSaveGState(cg);
                        CGContextConcatCTM(cg, cur.m);
                        CGContextSetBlendMode(cg, MtlCanvas2DBlend(cur.blend));
                        CGContextSetAlpha(cg, cur.alpha);
                        CGContextSetInterpolationQuality(cg, kCGInterpolationHigh);
                        // Local flip so the y-down source draws upright.
                        CGContextTranslateCTM(cg, dx, dy + dh);
                        CGContextScaleCTM(cg, 1, -1);
                        CGContextDrawImage(cg, CGRectMake(0, 0, dw, dh), draw);
                        CGContextRestoreGState(cg);
                        if (cropped) CGImageRelease(draw);
                        CGImageRelease(img);
                    }
                    if (provider) CGDataProviderRelease(provider);
                    if (cfData) CFRelease(cfData);
                    break;
                }
                // paths (line segments; the recorder flattened curves)
                case MC2D_BEGIN_PATH: figures.clear(); break;
                case MC2D_MOVE_TO:
                    figures.push_back(MtlC2DFigure{});
                    figures.back().pts.push_back(CGPointMake(a[0], a[1]));
                    break;
                case MC2D_LINE_TO:
                    if (figures.empty()) figures.push_back(MtlC2DFigure{});  // implicit moveTo
                    figures.back().pts.push_back(CGPointMake(a[0], a[1]));
                    break;
                case MC2D_CLOSE_PATH:
                    if (!figures.empty()) figures.back().closed = true;
                    break;
                case MC2D_FILL: {
                    const bool evenOdd = static_cast<int>(a[0]) == 1;
                    CGPathRef path = MtlBuildCanvas2DPath(figures, /*forceClose*/true, nullptr);
                    CGContextSaveGState(cg);
                    CGContextConcatCTM(cg, cur.m);
                    CGContextSetBlendMode(cg, MtlCanvas2DBlend(cur.blend));
                    CGContextAddPath(cg, path);
                    if (cur.fillGradient) {
                        if (evenOdd) CGContextEOClip(cg); else CGContextClip(cg);
                        CGContextSetAlpha(cg, cur.alpha);
                        MtlDrawCanvas2DGradient(cg, cur.fillGradient, cur.fillGradKind, cur.fillGradP);
                    } else {
                        CGContextSetRGBFillColor(cg, cur.fill[0], cur.fill[1], cur.fill[2], cur.fill[3] * cur.alpha);
                        if (evenOdd) CGContextEOFillPath(cg); else CGContextFillPath(cg);
                    }
                    CGContextRestoreGState(cg);
                    CGPathRelease(path);
                    break;
                }
                case MC2D_STROKE: {
                    CGPathRef path = MtlBuildCanvas2DPath(figures, /*forceClose*/false, nullptr);
                    CGContextSaveGState(cg);
                    CGContextConcatCTM(cg, cur.m);
                    CGContextSetBlendMode(cg, MtlCanvas2DBlend(cur.blend));
                    CGContextSetLineWidth(cg, cur.lineWidth);
                    CGContextSetLineCap(cg, MtlCanvas2DCap(cur.lineCap));
                    CGContextSetLineJoin(cg, MtlCanvas2DJoin(cur.lineJoin));
                    CGContextSetMiterLimit(cg, cur.miterLimit);
                    CGContextAddPath(cg, path);
                    if (cur.strokeGradient) {
                        CGContextReplacePathWithStrokedPath(cg);
                        CGContextClip(cg);
                        CGContextSetAlpha(cg, cur.alpha);
                        MtlDrawCanvas2DGradient(cg, cur.strokeGradient, cur.strokeGradKind, cur.strokeGradP);
                    } else {
                        CGContextSetRGBStrokeColor(cg, cur.stroke[0], cur.stroke[1], cur.stroke[2], cur.stroke[3] * cur.alpha);
                        CGContextStrokePath(cg);
                    }
                    CGContextRestoreGState(cg);
                    CGPathRelease(path);
                    break;
                }
                case MC2D_CLIP: {
                    const bool evenOdd = static_cast<int>(a[0]) == 1;
                    // Bake cur.m into the path and clip under the flip-only CTM
                    // so the clip lives in device space and survives later
                    // transform changes (it pops with the owning RESTORE).
                    CGPathRef path = MtlBuildCanvas2DPath(figures, /*forceClose*/true, &cur.m);
                    CGContextAddPath(cg, path);
                    if (evenOdd) CGContextEOClip(cg); else CGContextClip(cg);
                    CGPathRelease(path);
                    break;
                }
                case MC2D_SET_FONT: {
                    const int len = static_cast<int>(a[0]);
                    NSString* s = MtlDecodeCanvas2DString(a + 1, len);
                    cur.font = MtlParseCanvas2DFont(std::string([s UTF8String] ?: ""));
                    break;
                }
                case MC2D_FILL_TEXT:
                case MC2D_STROKE_TEXT: {
                    const int len = static_cast<int>(a[0]);
                    NSString* text = MtlDecodeCanvas2DString(a + 1, len);
                    if (text.length == 0) break;
                    const CGFloat x = a[1 + len], y = a[2 + len], maxWidth = a[3 + len];
                    CTFontRef font = MtlCreateCanvas2DCTFont(cur.font);
                    if (!font) break;
                    const CGFloat* col = (op == MC2D_FILL_TEXT) ? cur.fill : cur.stroke;
                    CGFloat comps[4] = { col[0], col[1], col[2], col[3] * cur.alpha };
                    CGColorRef color = CGColorCreate(space, comps);
                    NSDictionary* attrs = @{
                        (__bridge NSString*)kCTFontAttributeName: (__bridge id)font,
                        (__bridge NSString*)kCTForegroundColorAttributeName: (__bridge id)color,
                    };
                    NSAttributedString* attr = [[NSAttributedString alloc] initWithString:text attributes:attrs];
                    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attr);
                    if (line) {
                        CGContextSaveGState(cg);
                        CGContextConcatCTM(cg, cur.m);
                        CGContextSetBlendMode(cg, MtlCanvas2DBlend(cur.blend));
                        // Canvas default textBaseline is alphabetic: y is the
                        // baseline. Move there, flip y so glyphs draw upright.
                        CGContextTranslateCTM(cg, x, y);
                        CGContextScaleCTM(cg, 1, -1);
                        if (maxWidth > 0) {
                            const double tw = CTLineGetTypographicBounds(line, nullptr, nullptr, nullptr);
                            if (tw > maxWidth) CGContextScaleCTM(cg, maxWidth / tw, 1);
                        }
                        CGContextSetTextPosition(cg, 0, 0);
                        CTLineDraw(line, cg);
                        CGContextRestoreGState(cg);
                        CFRelease(line);
                    }
                    if (color) CGColorRelease(color);
                    CFRelease(font);
                    break;
                }
                default:
                    break;  // unhandled opcode (forward-compat) — already arity-skipped
            }
        }

        // Balance any clip-bearing save()s left unpopped by an unbalanced recipe.
        while (!stack.empty()) { CGContextRestoreGState(cg); stack.pop_back(); }

        CGContextRelease(cg);
        for (CGGradientRef g : gradients) CGGradientRelease(g);
        CGColorSpaceRelease(space);

        // Drain prior GPU work on this queue (notably the target's blank-fill
        // compute) so the CPU upload can't race it, then replace the texture.
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (commandQueue) {
            id<MTLCommandBuffer> drain = [commandQueue commandBuffer];
            [drain commit];
            [drain waitUntilCompleted];
        }
        [target replaceRegion:MTLRegionMake2D(0, 0, bw, bh)
                  mipmapLevel:0
                    withBytes:buffer.data()
                  bytesPerRow:bytesPerRow];
    }
}

void* MetalRenderer::CreateTextureFromRGBABytes(const uint8_t* rgbaBytes, int width, int height) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        if (!device || !rgbaBytes || width <= 0 || height <= 0) return nullptr;

        // Caller supplies PREMULTIPLIED RGBA — N6 round-trip reads pixels
        // back out of an already-premultiplied layer texture, so no
        // re-multiplication needed here.
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> texture = [device newTextureWithDescriptor:desc];
        if (!texture) return nullptr;

        MTLRegion region = MTLRegionMake2D(0, 0, (NSUInteger)width, (NSUInteger)height);
        [texture replaceRegion:region mipmapLevel:0
                     withBytes:rgbaBytes
                   bytesPerRow:(NSUInteger)width * 4u];
        return (__bridge_retained void*)texture;
    }
}

// Vector path raster (Frame node image output, #619)

namespace {

// PathData -> CGPath. Arcs are the one command CoreGraphics cannot take as
// written (SVG endpoint arcs); a path carrying any is flattened through the
// shared tessellator instead, so it still renders (as a fine polyline).
CGMutablePathRef BuildCGPathFromPathData(const magerie::PathData& data) {
    using namespace magerie;
    bool hasArc = false;
    for (const auto& cmd : data.GetCommands()) {
        if (std::holds_alternative<ArcToCmd>(cmd)) { hasArc = true; break; }
    }
    CGMutablePathRef path = CGPathCreateMutable();
    if (hasArc) {
        PathTessellator tess;
        for (const auto& poly : tess.Flatten(data)) {
            if (poly.empty()) continue;
            CGPathMoveToPoint(path, nullptr, poly[0].x, poly[0].y);
            for (size_t i = 1; i < poly.size(); i++) CGPathAddLineToPoint(path, nullptr, poly[i].x, poly[i].y);
        }
        return path;
    }
    bool open = false;
    for (const auto& cmd : data.GetCommands()) {
        std::visit([&](auto&& c) {
            using T = std::decay_t<decltype(c)>;
            if constexpr (std::is_same_v<T, MoveToCmd>) {
                CGPathMoveToPoint(path, nullptr, c.x, c.y); open = true;
            } else if constexpr (std::is_same_v<T, LineToCmd>) {
                if (!open) { CGPathMoveToPoint(path, nullptr, c.x, c.y); open = true; }
                else CGPathAddLineToPoint(path, nullptr, c.x, c.y);
            } else if constexpr (std::is_same_v<T, QuadToCmd>) {
                if (!open) { CGPathMoveToPoint(path, nullptr, c.x, c.y); open = true; }
                else CGPathAddQuadCurveToPoint(path, nullptr, c.cpx, c.cpy, c.x, c.y);
            } else if constexpr (std::is_same_v<T, CubicToCmd>) {
                if (!open) { CGPathMoveToPoint(path, nullptr, c.x, c.y); open = true; }
                else CGPathAddCurveToPoint(path, nullptr, c.cp1x, c.cp1y, c.cp2x, c.cp2y, c.x, c.y);
            } else if constexpr (std::is_same_v<T, CloseCmd>) {
                if (open) CGPathCloseSubpath(path);
                open = false;
            }
        }, cmd);
    }
    return path;
}

} // namespace

// Draw one gradient ramp over `box` (user units) under whatever clip the
// caller has already installed (#639 phase A2). The ramp itself comes from the
// shared CPU evaluator, not from CGGradient: the board draws the same gradient
// through GenerateGradientTexture, and a second implementation here would put
// the two surfaces a hair apart at every stop.
static void DrawGradientRampInBox(CGContextRef ctx, const magerie::GradientRamp& ramp,
                                  CGRect box, float scale) {
    if (!ramp.IsVisible() || box.size.width <= 0 || box.size.height <= 0) return;
    // Sample at the OUTPUT resolution so the ramp is as smooth as the raster
    // it lands in, capped so a pathological bbox cannot allocate unboundedly.
    constexpr int kMaxRampSide = 2048;
    const int w = std::max(1, std::min(kMaxRampSide, static_cast<int>(std::lround(box.size.width * scale))));
    const int h = std::max(1, std::min(kMaxRampSide, static_cast<int>(std::lround(box.size.height * scale))));
    std::vector<uint8_t> px(static_cast<size_t>(w) * static_cast<size_t>(h) * 4u);
    magerie::EvaluateGradientRamp(ramp, w, h, px.data());

    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    CGContextRef bmp = CGBitmapContextCreate(px.data(), static_cast<size_t>(w), static_cast<size_t>(h),
                                             8, static_cast<size_t>(w) * 4u, cs,
                                             kCGBitmapByteOrderDefault | kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(cs);
    if (!bmp) return;
    CGImageRef img = CGBitmapContextCreateImage(bmp);
    CGContextRelease(bmp);
    if (!img) return;

    // The raster's CTM is y-DOWN (flipped once at the top of the pass) and
    // CGContextDrawImage is y-up, so an unflipped draw lands the ramp upside
    // down - invisible on a symmetric gradient, wrong on every other one.
    CGContextSaveGState(ctx);
    CGContextTranslateCTM(ctx, box.origin.x, box.origin.y + box.size.height);
    CGContextScaleCTM(ctx, 1.0, -1.0);
    CGContextDrawImage(ctx, CGRectMake(0, 0, box.size.width, box.size.height), img);
    CGContextRestoreGState(ctx);
    CGImageRelease(img);
}

/** The box a path's gradients span: the caller's if it gave one (so the board
 *  and the raster use the same numbers), else the path's own bounds. */
static CGRect GradientBoxForPath(const magerie::IRenderer::VectorRasterPath& p) {
    if (p.paintBounds[2] > 0.0f && p.paintBounds[3] > 0.0f) {
        return CGRectMake(p.paintBounds[0], p.paintBounds[1], p.paintBounds[2], p.paintBounds[3]);
    }
    const magerie::Rect b = p.path.GetBounds();
    return CGRectMake(b.x, b.y, b.width, b.height);
}

void* MetalRenderer::RenderVectorPathsToTexture(const std::vector<VectorRasterPath>& paths,
                                                int width, int height, float scale) {
    if (width <= 0 || height <= 0 || !(scale > 0.0f)) return nullptr;
    // Same bitmap contract as CoreTextEngine::RenderToTexture: RGBA bytes,
    // premultiplied alpha, transparent start. CoreGraphics is the platform's
    // own path rasterizer, so even-odd, caps, joins and dashes come for free
    // and anti-aliasing matches the OS.
    std::vector<uint8_t> pixels(static_cast<size_t>(width) * static_cast<size_t>(height) * 4u, 0);
    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(pixels.data(), static_cast<size_t>(width), static_cast<size_t>(height),
                                             8, static_cast<size_t>(width) * 4u, cs,
                                             kCGBitmapByteOrderDefault | kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(cs);
    if (!ctx) return nullptr;

    // CoreGraphics is y-up from the bottom-left; the pipeline is y-down from
    // the top-left. Flip once, then user units scale uniformly.
    CGContextTranslateCTM(ctx, 0, height);
    CGContextScaleCTM(ctx, scale, -scale);
    CGContextSetShouldAntialias(ctx, true);
    CGContextSetAllowsAntialiasing(ctx, true);
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);

    for (const auto& p : paths) {
        if (p.path.IsEmpty()) continue;
        // A gradient paints where the flattened colour may not: a ramp whose
        // first stop is transparent still has opaque stops after it (#639 A2).
        const bool fillVisible = p.style.fill.IsVisible() || p.fillGradient.IsVisible();
        const bool strokeVisible = p.style.stroke.IsVisible()
            || (p.strokeGradient.IsVisible() && p.style.stroke.width > 0);
        if (!fillVisible && !strokeVisible) continue;
        const float opacity = std::max(0.0f, std::min(1.0f, p.style.opacity));
        if (opacity <= 0.0f) continue;

        CGMutablePathRef cgPath = BuildCGPathFromPathData(p.path);
        if (!cgPath) continue;
        CGContextSaveGState(ctx);
        const float* t = p.transform;
        CGContextConcatCTM(ctx, CGAffineTransformMake(t[0], t[1], t[2], t[3], t[4], t[5]));

        // A translucent member with BOTH fill and stroke must not double-blend
        // where they overlap: draw it through a transparency layer at the
        // member's alpha. A single paint takes the cheaper direct alpha.
        const bool layer = opacity < 1.0f && fillVisible && strokeVisible;
        if (layer) {
            CGContextSetAlpha(ctx, opacity);
            CGContextBeginTransparencyLayer(ctx, nullptr);
        } else {
            CGContextSetAlpha(ctx, opacity);
        }

        if (fillVisible) {
            const auto& f = p.style.fill;
            if (p.fillGradient.IsVisible()) {
                // Gradient fill (#639 A2): clip to the path - honouring the
                // fill rule, so a compound path's holes stay holes - and lay
                // the ramp over the paint box. Still ONE entry in the batch.
                CGContextSaveGState(ctx);
                CGContextAddPath(ctx, cgPath);
                if (f.rule == FillRule::EvenOdd) CGContextEOClip(ctx);
                else CGContextClip(ctx);
                DrawGradientRampInBox(ctx, p.fillGradient, GradientBoxForPath(p), scale);
                CGContextRestoreGState(ctx);
            } else {
                CGContextAddPath(ctx, cgPath);
                CGContextSetRGBFillColor(ctx, f.color.r, f.color.g, f.color.b, f.color.a);
                if (f.rule == FillRule::EvenOdd) CGContextEOFillPath(ctx);
                else CGContextFillPath(ctx);
            }
        }
        if (strokeVisible) {
            const auto& st = p.style.stroke;
            CGContextAddPath(ctx, cgPath);
            CGContextSetRGBStrokeColor(ctx, st.color.r, st.color.g, st.color.b, st.color.a);
            CGContextSetLineWidth(ctx, st.width);
            CGContextSetLineCap(ctx, st.cap == StrokeCap::Round ? kCGLineCapRound
                                   : st.cap == StrokeCap::Square ? kCGLineCapSquare : kCGLineCapButt);
            CGContextSetLineJoin(ctx, st.join == StrokeJoin::Round ? kCGLineJoinRound
                                    : st.join == StrokeJoin::Bevel ? kCGLineJoinBevel : kCGLineJoinMiter);
            CGContextSetMiterLimit(ctx, st.miterLimit);
            if (!st.dashPattern.empty()) {
                std::vector<CGFloat> dash(st.dashPattern.begin(), st.dashPattern.end());
                CGContextSetLineDash(ctx, st.dashOffset, dash.data(), dash.size());
            }
            if (p.strokeGradient.IsVisible()) {
                // Gradient stroke: the stroked OUTLINE becomes the clip (the
                // line width, cap, join and dash are already in the gstate, so
                // ReplacePathWithStrokedPath produces exactly the region the
                // solid stroke would have painted), then the same ramp draw.
                CGContextSaveGState(ctx);
                CGContextReplacePathWithStrokedPath(ctx);
                CGContextClip(ctx);
                DrawGradientRampInBox(ctx, p.strokeGradient, GradientBoxForPath(p), scale);
                CGContextRestoreGState(ctx);
            } else {
                CGContextStrokePath(ctx);
            }
        }

        if (layer) CGContextEndTransparencyLayer(ctx);
        CGContextRestoreGState(ctx);
        CGPathRelease(cgPath);
    }
    CGContextRelease(ctx);
    return CreateTextureFromRGBABytes(pixels.data(), width, height);
}

// A bilinear sampler with the same address mode on both axes.
static id<MTLSamplerState> NewLinearSampler(id<MTLDevice> device, MTLSamplerAddressMode mode) {
    MTLSamplerDescriptor* d = [[MTLSamplerDescriptor alloc] init];
    d.minFilter = d.magFilter = MTLSamplerMinMagFilterLinear;
    d.sAddressMode = d.tAddressMode = mode;
    return [device newSamplerStateWithDescriptor:d];
}

    void* MetalRenderer::ApplySharpen(void* texture, float amount, float radius, bool wrap) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            // Create compute pipeline lazily
            // Create output texture
            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(inputTex)
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) {
                NSLog(@"Failed to create sharpen output texture");
                return nullptr;
            }

            // Intermediate for the horizontal pass. Matches the INPUT format so
            // a 16F chain does not lose precision halfway through the blur (the
            // #429 reason the separable blur does the same).
            MTLTextureDescriptor* midDesc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:inputTex.pixelFormat
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            midDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
            id<MTLTexture> intermediate = [device newTextureWithDescriptor:midDesc];
            if (!intermediate) {
                NSLog(@"Failed to create sharpen intermediate texture");
                return nullptr;
            }

            // Create parameter buffer
            struct SharpenParams {
                float amount;
                float radius;
                int width;
                int height;
                int direction;
                int wrap;
                int _pad1;
                int _pad2;
            };

            SharpenParams params = {};
            params.amount = fmax(0.0f, fmin(2.0f, amount));
            // 16, not 5: the kernel's own extent cap, the Sharpen node's slider
            // max, and the documented script-API range all say 16. The host
            // clamp was left at 5 when #571 raised the others, so radius 6..16
            // was silently identical to 5 (2026-08-22 review). Affordable now
            // that the low-pass is separable.
            params.radius = fmax(0.1f, fmin(16.0f, radius));
            params.width = width;
            params.height = height;
            params.wrap = wrap ? 1 : 0;

            // Execute compute shader
            const bool batchMode = (tl_computeBatch != nullptr);
            id<MTLCommandBuffer> cmdBuffer = batchMode
                ? (__bridge id<MTLCommandBuffer>)tl_computeBatch
                : [commandQueue commandBuffer];

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_sharpenComputePipeline;

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            // Pass 0 horizontal (input -> intermediate), pass 1 vertical +
            // combine (intermediate + original -> output). Separate encoders so
            // the second pass observes the first's writes.
            for (int pass = 0; pass < 2; pass++) {
                params.direction = pass;

                MetalComputePass blurPass(cmdBuffer, *_kernels);
                id<MTLComputeCommandEncoder> encoder = blurPass.encoder;
                blurPass.Pipeline(pipeline);
                [encoder setTexture:(pass == 0 ? inputTex : intermediate) atIndex:0];
                [encoder setTexture:(pass == 0 ? intermediate : outputTexture) atIndex:1];
                [encoder setTexture:inputTex atIndex:2];
                blurPass.Bytes(&params, sizeof(params), 0);
                blurPass.Dispatch(threadGroups, threadGroupSize);
                [encoder endEncoding];
            }

            if (!batchMode) { [cmdBuffer commit]; [cmdBuffer waitUntilCompleted]; }

            return (__bridge_retained void*)outputTexture;
        }
    }

    void* MetalRenderer::ApplyColorAdjust(void* texture, float brightness, float contrast,
                                          float saturation, float hue) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            // Create compute pipeline lazily
            // Create output texture
            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(inputTex)
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) {
                NSLog(@"Failed to create colorAdjust output texture");
                return nullptr;
            }

            // Create parameter buffer
            struct ColorParams {
                float brightness;
                float contrast;
                float saturation;
                float hue;
                int width;
                int height;
            };

            ColorParams params;
            // As given past the sliders, as D2D: every value draws (#1199).
            params.brightness = brightness;
            params.contrast = contrast;
            params.saturation = saturation;
            params.hue = hue;
            params.width = width;
            params.height = height;

            bool batchMode = false;
            id<MTLCommandBuffer> cmdBuffer = OpCommandBuffer(commandQueue, batchMode);
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_colorAdjustComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            if (!batchMode) CommitWithoutWait(cmdBuffer, "ApplyColorAdjust");

            return (__bridge_retained void*)outputTexture;
        }
    }

    void* MetalRenderer::ApplyTransform(void* texture, float translateX, float translateY,
                                        float scale, float rotation, bool flipX, bool flipY) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;
            BOOL hasMipmaps = [inputTex mipmapLevelCount] > 1;

            // Create output texture (preserve mipmap state)
            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(inputTex)
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:hasMipmaps];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) {
                NSLog(@"Failed to create transform output texture");
                return nullptr;
            }

            // Create sampler
            MTLSamplerDescriptor* samplerDesc = [[MTLSamplerDescriptor alloc] init];
            samplerDesc.minFilter = MTLSamplerMinMagFilterLinear;
            samplerDesc.magFilter = MTLSamplerMinMagFilterLinear;
            samplerDesc.sAddressMode = MTLSamplerAddressModeClampToZero;
            samplerDesc.tAddressMode = MTLSamplerAddressModeClampToZero;
            id<MTLSamplerState> sampler = [device newSamplerStateWithDescriptor:samplerDesc];

            // Create parameter buffer
            struct TransformParams {
                float translateX;
                float translateY;
                float scale;
                float rotation;
                int flipX;
                int flipY;
                int width;
                int height;
            };

            TransformParams params;
            params.translateX = translateX;
            params.translateY = translateY;
            params.scale = (scale != 0.0f) ? scale : 1.0f;  // only 0 divides: 1, as D2D (#1199)
            params.rotation = rotation * M_PI / 180.0f;  // Convert degrees to radians
            params.flipX = flipX ? 1 : 0;
            params.flipY = flipY ? 1 : 0;
            params.width = width;
            params.height = height;

            // Execute compute shader
            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_transformComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
            pass.Bytes(&params, sizeof(params), 0);
            [encoder setSamplerState:sampler atIndex:0];

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            if (hasMipmaps) {
                id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
                [blit generateMipmapsForTexture:outputTexture];
                [blit endEncoding];
            }

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            return (__bridge_retained void*)outputTexture;
        }
    }

    void* MetalRenderer::ApplyLevels(void* texture, float inputBlack, float inputWhite,
                                     float gamma, float outputBlack, float outputWhite) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            // Create output texture (#429: preserve the input pixel format so a 16F
            // height chain survives Levels instead of re-quantizing to 8-bit).
            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:inputTex.pixelFormat
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) {
                NSLog(@"Failed to create levels output texture");
                return nullptr;
            }

            // Create parameter buffer
            struct LevelsParams {
                float inputBlack;
                float inputWhite;
                float gamma;
                float outputBlack;
                float outputWhite;
                int width;
                int height;
            };

            LevelsParams params;
            // As given, as D2D (#1199); a gamma <= 0 is undefined (1 / gamma): 0.0001.
            params.inputBlack = inputBlack;
            params.inputWhite = inputWhite;
            params.gamma = fmax(0.0001f, gamma);
            params.outputBlack = outputBlack;
            params.outputWhite = outputWhite;
            params.width = width;
            params.height = height;

            // Execute compute shader
            const bool batchMode = (tl_computeBatch != nullptr);
            id<MTLCommandBuffer> cmdBuffer = batchMode
                ? (__bridge id<MTLCommandBuffer>)tl_computeBatch
                : [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_levelsComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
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

    void* MetalRenderer::ApplyMask(void* texture, void* mask, bool invert) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture || !mask) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            id<MTLTexture> maskTex = (__bridge id<MTLTexture>)mask;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            // Create compute pipeline lazily
            // Create output texture
            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MagerieWidestFloatFormat({ inputTex, maskTex })
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) {
                NSLog(@"Failed to create mask output texture");
                return nullptr;
            }

            // Create parameter buffer
            struct MaskParams {
                int width;
                int height;
                int invert;
                // Where the mask sits relative to the dispatch (#638), as an
                // offset plus a scale on the normalised coordinate. The default
                // (0, 0, 1, 1) stretches the mask across the whole dispatch,
                // which is what ApplyMask wants, and reads it in integers
                // (#1076): floor(g * maskW / W). The float round trip
                // g / W * maskW can land just below g for a same-size mask and
                // read the pixel to its left (7 columns at W = 49 on the GPU).
                // A compositing layer whose bounds were CLAMPED to the viewport
                // passes the mapping for its UNCLAMPED rect instead, so the mask
                // stays on the geometry instead of stretching into the clamp.
                float u0;
                float v0;
                float uScale;
                float vScale;
            };

            MaskParams params;
            params.width = width;
            params.height = height;
            params.invert = invert ? 1 : 0;
            // Stretch the mask across the whole input: the identity mapping,
            // which the kernel reads in integers (#1076).
            params.u0 = 0.0f;
            params.v0 = 0.0f;
            params.uScale = 1.0f;
            params.vScale = 1.0f;

            // Execute compute shader
            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_maskComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:maskTex atIndex:1];
            [encoder setTexture:outputTexture atIndex:2];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            return (__bridge_retained void*)outputTexture;
        }
    }

    void* MetalRenderer::ApplyComposite(void* baseTexture, void* overlayTexture) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !baseTexture || !overlayTexture) return nullptr;

            id<MTLTexture> baseTex = (__bridge id<MTLTexture>)baseTexture;
            id<MTLTexture> overlayTex = (__bridge id<MTLTexture>)overlayTexture;
            int width = (int)baseTex.width;
            int height = (int)baseTex.height;

            // Create compute pipeline lazily
            // Create output texture
            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MagerieWidestFloatFormat({ baseTex, overlayTex })
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) {
                NSLog(@"Failed to create composite output texture");
                return nullptr;
            }

            // Create parameter buffer
            struct CompositeParams {
                int width;
                int height;
            };

            CompositeParams params;
            params.width = width;
            params.height = height;

            // Execute compute shader
            const bool batchMode = (tl_computeBatch != nullptr);
            id<MTLCommandBuffer> cmdBuffer = batchMode
                ? (__bridge id<MTLCommandBuffer>)tl_computeBatch
                : [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_compositeComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:baseTex atIndex:0];
            [encoder setTexture:overlayTex atIndex:1];
            [encoder setTexture:outputTexture atIndex:2];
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

    void* MetalRenderer::ApplyInvert(void* texture, int channels) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:inputTex.pixelFormat   // #429: preserve 16F
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            struct InvertParams {
                int width;
                int height;
                int channels;
            };

            InvertParams params;
            params.width = width;
            params.height = height;
            params.channels = channels;

            const bool batchMode = (tl_computeBatch != nullptr);
            id<MTLCommandBuffer> cmdBuffer = batchMode
                ? (__bridge id<MTLCommandBuffer>)tl_computeBatch
                : [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_invertComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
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

    void* MetalRenderer::ApplyThreshold(void* texture, float threshold, float smoothness) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(inputTex)
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            struct ThresholdParams {
                float threshold;
                float smoothness;
                int width;
                int height;
            };

            ThresholdParams params;
            params.threshold = threshold;  // as given, as D2D: every value draws (#1199)
            params.smoothness = smoothness;
            params.width = width;
            params.height = height;

            const bool batchMode = (tl_computeBatch != nullptr);
            id<MTLCommandBuffer> cmdBuffer = batchMode
                ? (__bridge id<MTLCommandBuffer>)tl_computeBatch
                : [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_thresholdComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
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

    void* MetalRenderer::ApplyCrop(void* texture, float left, float top, float right, float bottom,
                                    int& outWidth, int& outHeight) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int srcWidth = (int)inputTex.width;
            int srcHeight = (int)inputTex.height;

            // Clamp normalized coordinates
            float l = fmax(0.0f, fmin(1.0f, left));
            float t = fmax(0.0f, fmin(1.0f, top));
            float r = fmax(0.0f, fmin(1.0f, right));
            float b = fmax(0.0f, fmin(1.0f, bottom));

            if (r <= l || b <= t) return nullptr;

            const CropPixels crop = CropToPixels(l, t, r, b, srcWidth, srcHeight);
            int srcX = crop.x;
            int srcY = crop.y;
            int cropW = crop.width;
            int cropH = crop.height;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(inputTex)
                width:(NSUInteger)cropW
                height:(NSUInteger)cropH
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            struct CropParams {
                int srcWidth;
                int srcHeight;
                int srcX;
                int srcY;
                int dstWidth;
                int dstHeight;
            };

            CropParams params;
            params.srcWidth = srcWidth;
            params.srcHeight = srcHeight;
            params.srcX = srcX;
            params.srcY = srcY;
            params.dstWidth = cropW;
            params.dstHeight = cropH;

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_cropComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (cropW + threadGroupSize.width - 1) / threadGroupSize.width,
                (cropH + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            outWidth = cropW;
            outHeight = cropH;

            return (__bridge_retained void*)outputTexture;
        }
    }

    void* MetalRenderer::CropExtendTexture(void* texture, int newWidth, int newHeight,
                                             int offsetX, int offsetY,
                                             int& outWidth, int& outHeight) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int srcWidth = (int)inputTex.width;
            int srcHeight = (int)inputTex.height;

            int dstW = fmax(1, newWidth);
            int dstH = fmax(1, newHeight);

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(inputTex)
                width:(NSUInteger)dstW
                height:(NSUInteger)dstH
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            struct CropExtendParams {
                int srcWidth;
                int srcHeight;
                int dstWidth;
                int dstHeight;
                int offsetX;
                int offsetY;
            };

            CropExtendParams params;
            params.srcWidth = srcWidth;
            params.srcHeight = srcHeight;
            params.dstWidth = dstW;
            params.dstHeight = dstH;
            params.offsetX = offsetX;
            params.offsetY = offsetY;

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_cropExtendComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (dstW + threadGroupSize.width - 1) / threadGroupSize.width,
                (dstH + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            outWidth = dstW;
            outHeight = dstH;

            return (__bridge_retained void*)outputTexture;
        }
    }

    bool MetalRenderer::ApplyChannelSplit(void* texture, void*& outR, void*& outG, void*& outB, void*& outA) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return false;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            // Create 4 output textures
            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> texR = [device newTextureWithDescriptor:desc];
            id<MTLTexture> texG = [device newTextureWithDescriptor:desc];
            id<MTLTexture> texB = [device newTextureWithDescriptor:desc];
            id<MTLTexture> texA = [device newTextureWithDescriptor:desc];
            if (!texR || !texG || !texB || !texA) return false;

            struct ChannelSplitParams {
                int width;
                int height;
            };

            ChannelSplitParams params;
            params.width = width;
            params.height = height;

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_channelSplitComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:texR atIndex:1];
            [encoder setTexture:texG atIndex:2];
            [encoder setTexture:texB atIndex:3];
            [encoder setTexture:texA atIndex:4];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            outR = (__bridge_retained void*)texR;
            outG = (__bridge_retained void*)texG;
            outB = (__bridge_retained void*)texB;
            outA = (__bridge_retained void*)texA;
            return true;
        }
    }

    void* MetalRenderer::ApplyChannelMerge(void* texR, void* texG, void* texB, void* texA,
                                            int width, int height) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || width <= 0 || height <= 0) return nullptr;

            // Create 1x1 dummy textures for missing inputs
            MTLTextureDescriptor* dummyDesc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                width:1 height:1 mipmapped:NO];
            dummyDesc.usage = MTLTextureUsageShaderRead;

            id<MTLTexture> dummyBlack = [device newTextureWithDescriptor:dummyDesc];
            id<MTLTexture> dummyWhite = [device newTextureWithDescriptor:dummyDesc];
            uint8_t blackPixel[4] = {0, 0, 0, 255};
            uint8_t whitePixel[4] = {255, 255, 255, 255};
            [dummyBlack replaceRegion:MTLRegionMake2D(0,0,1,1) mipmapLevel:0 withBytes:blackPixel bytesPerRow:4];
            [dummyWhite replaceRegion:MTLRegionMake2D(0,0,1,1) mipmapLevel:0 withBytes:whitePixel bytesPerRow:4];

            id<MTLTexture> inputR = texR ? (__bridge id<MTLTexture>)texR : dummyBlack;
            id<MTLTexture> inputG = texG ? (__bridge id<MTLTexture>)texG : dummyBlack;
            id<MTLTexture> inputB = texB ? (__bridge id<MTLTexture>)texB : dummyBlack;
            id<MTLTexture> inputA = texA ? (__bridge id<MTLTexture>)texA : dummyWhite;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MagerieWidestFloatFormat({ inputR, inputG, inputB, inputA })
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            struct ChannelMergeParams {
                int width;
                int height;
            };

            ChannelMergeParams params;
            params.width = width;
            params.height = height;

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_channelMergeComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputR atIndex:0];
            [encoder setTexture:inputG atIndex:1];
            [encoder setTexture:inputB atIndex:2];
            [encoder setTexture:inputA atIndex:3];
            [encoder setTexture:outputTexture atIndex:4];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            return (__bridge_retained void*)outputTexture;
        }
    }

    void* MetalRenderer::ApplyTile(void* texture, int repeatX, int repeatY,
                                    float offsetX, float offsetY, bool mirror) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(inputTex)
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            struct TileParams {
                int repeatX;
                int repeatY;
                int mirror;
                int pad;
                float offsetX;
                float offsetY;
                int width;
                int height;
            };

            TileParams params;
            params.repeatX = repeatX;
            params.repeatY = repeatY;
            params.mirror = mirror ? 1 : 0;
            params.pad = 0;
            params.offsetX = offsetX;
            params.offsetY = offsetY;
            params.width = width;
            params.height = height;

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_tileComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            return (__bridge_retained void*)outputTexture;
        }
    }

    void* MetalRenderer::ApplyFloodFillRandomGrayscale(void* texture,
                                                        float bias, float range,
                                                        uint32_t seed) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture || !_floodFillRandomGrayscaleComputePipeline) {
                return nullptr;
            }

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width  = (int)inputTex.width;
            int height = (int)inputTex.height;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            // Layout must match shader's FloodFillRandomGrayscaleParams.
            struct FloodFillRandomGrayscaleParams {
                int      width;
                int      height;
                float    bias;
                float    range;
                uint32_t seed;
                uint32_t _pad0;
                uint32_t _pad1;
                uint32_t _pad2;
            };

            FloodFillRandomGrayscaleParams params;
            params.width  = width;
            params.height = height;
            params.bias   = std::max(0.0f, std::min(1.0f, bias));
            params.range  = std::max(0.0f, std::min(1.0f, range));
            params.seed   = seed;
            params._pad0  = 0;
            params._pad1  = 0;
            params._pad2  = 0;

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline =
                (__bridge id<MTLComputePipelineState>)_floodFillRandomGrayscaleComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width  + threadGroupSize.width  - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            return (__bridge_retained void*)outputTexture;
        }
    }

    bool MetalRenderer::ApplyParticles(int outWidth, int outHeight,
                                        const float* particleData, int particleCount,
                                        int shapeType, const Color& color, const Color& bgColor,
                                        int blendMode,
                                        void** imageOut, void** idOut) {
        @autoreleasepool {
            if (!imageOut || !idOut) return false;
            *imageOut = nullptr;
            *idOut    = nullptr;

            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || outWidth <= 0 || outHeight <= 0
                || !_particlesComputePipeline) {
                return false;
            }
            if (particleCount < 0 || !particleData) particleCount = 0;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                width:(NSUInteger)outWidth
                height:(NSUInteger)outHeight
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
            id<MTLTexture> imageTexture = [device newTextureWithDescriptor:desc];
            id<MTLTexture> idTexture    = [device newTextureWithDescriptor:desc];
            if (!imageTexture || !idTexture) return false;

            // Layout must match the kernel's Particle (12 floats, 48 bytes) -
            // the flat input IS that layout, so it uploads as-is.
            constexpr size_t kParticleBytes = 12 * sizeof(float);
            const size_t bufLen = std::max<size_t>(1, (size_t)particleCount) * kParticleBytes;
            id<MTLBuffer> particleBuf = particleCount > 0
                ? [device newBufferWithBytes:particleData length:bufLen options:MTLResourceStorageModeShared]
                : [device newBufferWithLength:bufLen options:MTLResourceStorageModeShared];
            if (!particleBuf) return false;

            struct ParticleParams {
                int   outWidth, outHeight, count, shapeType;
                int   blendMode, _q0, _q1, _q2;
                float colR, colG, colB, _q3;
                float bgR, bgG, bgB, bgA;
            };
            ParticleParams params;
            memset(&params, 0, sizeof(params));
            params.outWidth  = outWidth;
            params.outHeight = outHeight;
            params.count     = particleCount;
            params.shapeType = shapeType;
            params.blendMode = blendMode;
            params.colR = color.r; params.colG = color.g; params.colB = color.b;
            params.bgR = bgColor.r; params.bgG = bgColor.g; params.bgB = bgColor.b; params.bgA = bgColor.a;

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;
            id<MTLComputePipelineState> pipeline =
                (__bridge id<MTLComputePipelineState>)_particlesComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:imageTexture atIndex:0];
            [encoder setTexture:idTexture    atIndex:1];
            pass.Buffer(particleBuf, 0, 0);
            pass.Bytes(&params, sizeof(params), 1);

            // 16x16 = 256 threads: the kernel's cooperative cull assumes it.
            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (outWidth  + 15) / 16,
                (outHeight + 15) / 16,
                1
            );
            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];
            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            *imageOut = (__bridge_retained void*)imageTexture;
            *idOut    = (__bridge_retained void*)idTexture;
            return true;
        }
    }

    void* MetalRenderer::ApplyGradientMap(void* texture, const float* stops, int stopCount, const float* stopAlphas) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture || !stops || stopCount <= 0) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(inputTex)
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            // Pack params struct matching the shader's GradientMapParams layout
            struct GradientMapParams {
                int width;
                int height;
                int stopCount;
                int pad;
                float stops[32 * 4]; // float4 stops[32] = (position, r, g, b)
                float alphas[32];    // float4 alphas[8]: stop i's alpha
            };

            GradientMapParams params;
            memset(&params, 0, sizeof(params));
            params.width = width;
            params.height = height;
            params.stopCount = std::min(stopCount, 32);
            params.pad = 0;

            // Copy stops (each stop = 4 floats: position, r, g, b)
            for (int i = 0; i < params.stopCount; i++) {
                params.stops[i * 4 + 0] = stops[i * 4 + 0]; // position
                params.stops[i * 4 + 1] = stops[i * 4 + 1]; // r
                params.stops[i * 4 + 2] = stops[i * 4 + 2]; // g
                params.stops[i * 4 + 3] = stops[i * 4 + 3]; // b
                params.alphas[i] = stopAlphas ? stopAlphas[i] : 1.0f;
            }

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_gradientMapComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            return (__bridge_retained void*)outputTexture;
        }
    }

    void* MetalRenderer::ApplyHSLAdjust(void* texture, float hue, float saturation, float lightness,
                                         float targetHue, float targetRange, float targetFalloff) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !texture) return nullptr;

            id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
            int width = (int)inputTex.width;
            int height = (int)inputTex.height;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(inputTex)
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            struct HSLAdjustParams {
                float hue;
                float saturation;
                float lightness;
                float targetHue;
                float targetRange;
                float targetFalloff;
                int width;
                int height;
            };

            HSLAdjustParams params;
            params.hue = hue;
            params.saturation = saturation;
            params.lightness = lightness;
            params.targetHue = targetHue;
            params.targetRange = targetRange;
            params.targetFalloff = targetFalloff;
            params.width = width;
            params.height = height;

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_hslAdjustComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:inputTex atIndex:0];
            [encoder setTexture:outputTexture atIndex:1];
            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            return (__bridge_retained void*)outputTexture;
        }
    }

    void* MetalRenderer::ApplyWarp(void* sourceTexture, void* displacementTexture, float strength, bool wrap) {
        @autoreleasepool {
            id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
            id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
            if (!device || !commandQueue || !sourceTexture || !displacementTexture) return nullptr;

            id<MTLTexture> sourceTex = (__bridge id<MTLTexture>)sourceTexture;
            id<MTLTexture> dispTex = (__bridge id<MTLTexture>)displacementTexture;
            int width = (int)sourceTex.width;
            int height = (int)sourceTex.height;

            MTLTextureDescriptor* desc = [MTLTextureDescriptor
                texture2DDescriptorWithPixelFormat:MageriePreserveFloatFormat(sourceTex)
                width:(NSUInteger)width
                height:(NSUInteger)height
                mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

            id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
            if (!outputTexture) return nullptr;

            // Edges Wrap: a pixel pushed off one side picks up the other.
            id<MTLSamplerState> sampler = NewLinearSampler(device, wrap ? MTLSamplerAddressModeRepeat : MTLSamplerAddressModeClampToEdge);

            struct WarpParams {
                float strength;
                int width;
                int height;
            };

            WarpParams params;
            params.strength = strength;
            params.width = width;
            params.height = height;

            id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> encoder = pass.encoder;

            id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_warpComputePipeline;
            pass.Pipeline(pipeline);
            [encoder setTexture:sourceTex atIndex:0];
            [encoder setTexture:dispTex atIndex:1];
            [encoder setTexture:outputTexture atIndex:2];
            pass.Bytes(&params, sizeof(params), 0);
            [encoder setSamplerState:sampler atIndex:0];

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (width + threadGroupSize.width - 1) / threadGroupSize.width,
                (height + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );

            pass.Dispatch(threadGroups, threadGroupSize);
            [encoder endEncoding];

            [cmdBuffer commit];
            [cmdBuffer waitUntilCompleted];

            return (__bridge_retained void*)outputTexture;
        }
    }

bool MetalRenderer::GenerateSDFShapeTexture(int width, int height, int shapeType,
                                              float size, float edgeBand, float rotation,
                                              float offsetX, float offsetY,
                                              float paramA, float paramB, float paramC, float paramD,
                                              const Color& fillColor, const Color& edgeColor, const Color& bgColor,
                                              void** sdfOut, void** imageOut, bool float32, bool stretch) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || width <= 0 || height <= 0 || !sdfOut || !imageOut) return false;

        *sdfOut = nullptr;
        *imageOut = nullptr;

        // Create two output textures. The colored image is RGBA8 (RGBA32F for
        // Bit Depth 32); the SDF channel is RGBA16Float (#430 Part 3) so it can
        // hold the signed distance in pixels (well outside [0,1]) without clamping.
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:(float32 ? MTLPixelFormatRGBA32Float : MTLPixelFormatRGBA8Unorm)
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        MTLTextureDescriptor* sdfDesc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA16Float
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        sdfDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> sdfTexture = [device newTextureWithDescriptor:sdfDesc];
        id<MTLTexture> imageTexture = [device newTextureWithDescriptor:desc];
        if (!sdfTexture || !imageTexture) {
            NSLog(@"Failed to create SDF shape output textures");
            return false;
        }

        // Create parameter buffer matching SDFShapeParams struct in shader
        struct SDFShapeParams {
            int width;
            int height;
            int shapeType;
            int pad0;
            float size;
            float edgeBand;
            float rotation;
            float offsetX;
            float offsetY;
            float paramA;
            float paramB;
            float paramC;
            float paramD;
            float stretch;
            float pad2;
            float pad3;
            float fillColor[4];
            float edgeColor[4];
            float bgColor[4];
        };

        SDFShapeParams params;
        params.width = width;
        params.height = height;
        params.shapeType = shapeType;
        params.pad0 = 0;
        params.size = size;
        params.edgeBand = edgeBand;
        params.rotation = rotation;
        params.offsetX = offsetX;
        params.offsetY = offsetY;
        params.paramA = paramA;
        params.paramB = paramB;
        params.paramC = paramC;
        params.paramD = paramD;
        params.stretch = stretch ? 1.0f : 0.0f;
        params.pad2 = 0;
        params.pad3 = 0;
        params.fillColor[0] = fillColor.r;
        params.fillColor[1] = fillColor.g;
        params.fillColor[2] = fillColor.b;
        params.fillColor[3] = fillColor.a;
        params.edgeColor[0] = edgeColor.r;
        params.edgeColor[1] = edgeColor.g;
        params.edgeColor[2] = edgeColor.b;
        params.edgeColor[3] = edgeColor.a;
        params.bgColor[0] = bgColor.r;
        params.bgColor[1] = bgColor.g;
        params.bgColor[2] = bgColor.b;
        params.bgColor[3] = bgColor.a;

        // Execute compute shader
        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_sdfShapeComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:sdfTexture atIndex:0];
        [encoder setTexture:imageTexture atIndex:1];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (width + threadGroupSize.width - 1) / threadGroupSize.width,
            (height + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        [cmdBuffer commit];
        [cmdBuffer waitUntilCompleted];

        *sdfOut = (__bridge_retained void*)sdfTexture;
        *imageOut = (__bridge_retained void*)imageTexture;
        return true;
    }
}

// Brush Painting Operations

// Shared body for CreateBlankTexture / CreateBlankTextureF16 (#574 Phase B).
// The fill kernel is format-agnostic (texture2d<float, access::write>), so the
// only difference between the two is the descriptor's pixel format.
static void* MagerieCreateBlankTextureFormat(void* devicePtr, void* queuePtr, MetalKernels& kernels,
                                             void* blankPipelinePtr, MTLPixelFormat fmt,
                                             int width, int height,
                                             float r, float g, float b, float a) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)devicePtr;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)queuePtr;
        if (!device || !commandQueue || width <= 0 || height <= 0) return nullptr;

        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:fmt
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
        if (!outputTexture) {
            NSLog(@"Failed to create blank texture");
            return nullptr;
        }

        struct BlankParams {
            float r, g, b, a;
            int width, height;
        };

        BlankParams params;
        params.r = fmax(0.0f, fmin(1.0f, r));
        params.g = fmax(0.0f, fmin(1.0f, g));
        params.b = fmax(0.0f, fmin(1.0f, b));
        params.a = fmax(0.0f, fmin(1.0f, a));
        params.width = width;
        params.height = height;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)blankPipelinePtr;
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

        [cmdBuffer commit];

        return (__bridge_retained void*)outputTexture;
    }
}

void* MetalRenderer::CreateBlankTexture(int width, int height, float r, float g, float b, float a) {
    return MagerieCreateBlankTextureFormat(_device, _commandQueue, *_kernels, _blankComputePipeline,
                                           MTLPixelFormatRGBA8Unorm, width, height, r, g, b, a);
}

void* MetalRenderer::CreateBlankTextureF16(int width, int height, float r, float g, float b, float a) {
    return MagerieCreateBlankTextureFormat(_device, _commandQueue, *_kernels, _blankComputePipeline,
                                           MTLPixelFormatRGBA16Float, width, height, r, g, b, a);
}

// Fused dab batches (#767 finding 11, docs/brush-stamp-batch.md): a dab's
// region in the fused batch is exactly the single-dab dispatch region below
// (BrushStampBatch / BrushStampTexturedBatch); binning is canvas/DabTileBins.h.
static bool SingleDabRegion(float cx, float cy, float radius, int width, int height, FusedDabRect& out) {
    out.minX = std::max(0, (int)(cx - radius));
    out.minY = std::max(0, (int)(cy - radius));
    out.maxX = std::min(width, (int)(cx + radius + 1));
    out.maxY = std::min(height, (int)(cy + radius + 1));
    return out.maxX - out.minX > 0 && out.maxY - out.minY > 0;
}

void MetalRenderer::BrushStamp(void* texture, float x, float y, float radius, float hardness,
                                float r, float g, float b, float a, float opacity, int blendMode,
                                int renderingMode,
                                void* grainTex, int grainW, int grainH,
                                float grainDepth, float grainScale,
                                int grainMode, float grade,
                                void* maskTex,
                                float grainOffsetX, float grainOffsetY,
                                float buildup, int grainApply, float grainDetail, float grainDepthMin,
                                int aliasedShape, float grainMovement) {
    @autoreleasepool {
        if (!texture) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        int width = (int)[tex width];
        int height = (int)[tex height];

        // Only dispatch threads covering the brush bounding box for performance
        int minX = std::max(0, (int)(x - radius));
        int minY = std::max(0, (int)(y - radius));
        int maxX = std::min(width, (int)(x + radius + 1));
        int maxY = std::min(height, (int)(y + radius + 1));
        int regionW = maxX - minX;
        int regionH = maxY - minY;

        if (regionW <= 0 || regionH <= 0) {
            return;
        }

        struct BrushStampParams {
            float x, y;
            float radius;
            float hardness;
            float r, g, b, a;
            float opacity;
            int blendMode;
            int width, height;
            int originX, originY;
            int renderingMode;
            int hasGrain;
            float grainDepth;
            float grainScale;
            int grainMode;
            float grade;
            int grainW, grainH;
            float grainOffsetX, grainOffsetY;
            float grainMovement;
            int hasMask;
            float buildup;
            int grainApply;
            float grainDetail;
            float grainDepthMin;
            int aliasedShape;
        };

        BrushStampParams params;
        params.x = x;
        params.y = y;
        params.radius = radius;
        params.hardness = hardness;
        params.r = r;
        params.g = g;
        params.b = b;
        params.a = a;
        params.opacity = opacity;
        params.blendMode = blendMode;
        params.width = width;
        params.height = height;
        params.originX = minX;
        params.originY = minY;
        params.renderingMode = renderingMode;
        params.hasGrain = grainTex ? 1 : 0;
        params.grainDepth = grainDepth;
        params.grainScale = grainScale;
        params.grainMode = grainMode;
        params.grade = grade;
        params.grainW = grainW;
        params.grainH = grainH;
        params.grainOffsetX = grainOffsetX;
        params.grainOffsetY = grainOffsetY;
        params.grainMovement = grainMovement;
        params.hasMask = maskTex ? 1 : 0;
        params.buildup = buildup;
        params.grainApply = grainApply;
        params.grainDetail = grainDetail;
        params.grainDepthMin = grainDepthMin;
        params.aliasedShape = aliasedShape;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_brushStampComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];
        if (grainTex) {
            id<MTLTexture> grain = (__bridge id<MTLTexture>)grainTex;
            [encoder setTexture:grain atIndex:1];
        }
        if (maskTex) {
            id<MTLTexture> mask = (__bridge id<MTLTexture>)maskTex;
            [encoder setTexture:mask atIndex:2];
        }
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (regionW + threadGroupSize.width - 1) / threadGroupSize.width,
            (regionH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        [cmdBuffer commit];
    }
}

void MetalRenderer::BrushStampTextured(void* texture, void* shapeTex, float x, float y, float radius,
                                        float hardness, float r, float g, float b, float a,
                                        float opacity, int blendMode, float rotation,
                                        int renderingMode,
                                        void* grainTex, int grainW, int grainH,
                                        float grainDepth, float grainScale,
                                        int grainMode, float grade,
                                        void* maskTex,
                                        float roundness, bool flipX, bool flipY,
                                        float grainOffsetX, float grainOffsetY,
                                        float buildup, int grainApply, float grainDetail, float grainDepthMin, float grainMovement) {
    @autoreleasepool {
        if (!texture || !shapeTex) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        id<MTLTexture> shape = (__bridge id<MTLTexture>)shapeTex;
        int width = (int)[tex width];
        int height = (int)[tex height];

        // Only dispatch threads covering the brush bounding box for performance
        int minX = std::max(0, (int)(x - radius));
        int minY = std::max(0, (int)(y - radius));
        int maxX = std::min(width, (int)(x + radius + 1));
        int maxY = std::min(height, (int)(y + radius + 1));
        int regionW = maxX - minX;
        int regionH = maxY - minY;

        if (regionW <= 0 || regionH <= 0) return;

        struct BrushStampTexturedParams {
            float x, y;
            float radius;
            float hardness;
            float r, g, b, a;
            float opacity;
            int blendMode;
            int width, height;
            int originX, originY;
            float rotation;
            int shapeW, shapeH;
            int renderingMode;
            int hasGrain;
            float grainDepth;
            float grainScale;
            int grainMode;
            float grade;
            int grainW, grainH;
            float grainOffsetX, grainOffsetY;
            float grainMovement;
            int hasMask;
            float roundness;
            int flipX, flipY;
            float buildup;
            int grainApply;
            float grainDetail;
            float grainDepthMin;
        };

        BrushStampTexturedParams params;
        params.x = x;
        params.y = y;
        params.radius = radius;
        params.hardness = hardness;
        params.r = r;
        params.g = g;
        params.b = b;
        params.a = a;
        params.opacity = opacity;
        params.blendMode = blendMode;
        params.width = width;
        params.height = height;
        params.originX = minX;
        params.originY = minY;
        params.rotation = rotation;
        params.shapeW = (int)[shape width];
        params.shapeH = (int)[shape height];
        params.renderingMode = renderingMode;
        params.hasGrain = grainTex ? 1 : 0;
        params.grainDepth = grainDepth;
        params.grainScale = grainScale;
        params.grainMode = grainMode;
        params.grade = grade;
        params.grainW = grainW;
        params.grainH = grainH;
        params.grainOffsetX = grainOffsetX;
        params.grainOffsetY = grainOffsetY;
        params.grainMovement = grainMovement;
        params.hasMask = maskTex ? 1 : 0;
        params.roundness = roundness;
        params.flipX = flipX ? 1 : 0;
        params.flipY = flipY ? 1 : 0;
        params.buildup = buildup;
        params.grainApply = grainApply;
        params.grainDetail = grainDetail;
        params.grainDepthMin = grainDepthMin;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_brushStampTexturedComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];
        [encoder setTexture:shape atIndex:1];
        if (grainTex) {
            id<MTLTexture> grain = (__bridge id<MTLTexture>)grainTex;
            [encoder setTexture:grain atIndex:2];
        }
        if (maskTex) {
            id<MTLTexture> mask = (__bridge id<MTLTexture>)maskTex;
            [encoder setTexture:mask atIndex:3];
        }
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (regionW + threadGroupSize.width - 1) / threadGroupSize.width,
            (regionH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        [cmdBuffer commit];
    }
}

void MetalRenderer::BrushStampBatch(void* texture, int count,
                                      const float* xs, const float* ys,
                                      const float* sizes, const float* opacities,
                                      float hardness,
                                      float r, float g, float b, float a,
                                      int blendMode, int renderingMode,
                                      void* grainTex,
                                      float grainDepth, float grainScale,
                                      int grainMode, float grade,
                                      void* maskTex,
                                      float grainOffsetX, float grainOffsetY,
                                      const float* buildups, int grainApply, float grainDetail, float grainDepthMin,
                                      int aliasedShape, float grainMovement) {
    @autoreleasepool {
        if (!texture || count <= 0) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        int width = (int)[tex width];
        int height = (int)[tex height];

        int grainTexW = 0, grainTexH = 0;
        if (grainTex) {
            id<MTLTexture> grain = (__bridge id<MTLTexture>)grainTex;
            grainTexW = (int)[grain width];
            grainTexH = (int)[grain height];
        }

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_brushStampComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];
        if (grainTex) {
            id<MTLTexture> grain = (__bridge id<MTLTexture>)grainTex;
            [encoder setTexture:grain atIndex:1];
        }
        if (maskTex) {
            id<MTLTexture> mask = (__bridge id<MTLTexture>)maskTex;
            [encoder setTexture:mask atIndex:2];
        }

        struct BrushStampParams {
            float x, y;
            float radius;
            float hardness;
            float r, g, b, a;
            float opacity;
            int blendMode;
            int width, height;
            int originX, originY;
            int renderingMode;
            int hasGrain;
            float grainDepth;
            float grainScale;
            int grainMode;
            float grade;
            int grainW, grainH;
            float grainOffsetX, grainOffsetY;
            float grainMovement;
            int hasMask;
            float buildup;
            int grainApply;
            float grainDetail;
            float grainDepthMin;
            int aliasedShape;
        };

        // Fused batch (#767 finding 11, docs/brush-stamp-batch.md): ONE
        // dispatch over the dabs' union rect instead of one dispatch + one
        // texture barrier per dab, whose fixed cost is what a small brush on a
        // big canvas pays hundreds of times a frame. Float targets only (the
        // live stroke buffer is 16F); an 8-bit target keeps the per-dab loop.
        const MTLPixelFormat targetFormat = [tex pixelFormat];
        const bool floatTarget = targetFormat == MTLPixelFormatRGBA16Float ||
                                 targetFormat == MTLPixelFormatRGBA32Float;
        void* fusedPs = (count > 1 && floatTarget) ? FusedStampPipeline(false, FusedRoundMode((int)targetFormat)) : nullptr;
        if (fusedPs) {
            struct FusedDab { float x, y, radius, opacity, buildup; };
            std::vector<FusedDab> fusedDabs;
            std::vector<FusedDabRect> rects;
            fusedDabs.reserve(count);
            rects.reserve(count);
            for (int i = 0; i < count; i++) {
                FusedDabRect rect;
                if (!SingleDabRegion(xs[i], ys[i], sizes[i], width, height, rect)) continue;
                fusedDabs.push_back({xs[i], ys[i], sizes[i], opacities[i], buildups ? buildups[i] : 0.0f});
                rects.push_back(rect);
            }
            if (fusedDabs.empty()) {
                [encoder endEncoding];
                [cmdBuffer commit];
                return;
            }
            FusedDabBins bins = BinFusedDabs(rects);

            struct BrushStampFusedParams {
                BrushStampParams shared;
                int regionW, regionH;
                int tilesX;
                int binTile;
            };
            BrushStampFusedParams fp = {};
            fp.shared.hardness = hardness;
            fp.shared.r = r; fp.shared.g = g; fp.shared.b = b; fp.shared.a = a;
            fp.shared.blendMode = blendMode;
            fp.shared.width = width;
            fp.shared.height = height;
            fp.shared.originX = bins.originX;
            fp.shared.originY = bins.originY;
            fp.shared.renderingMode = renderingMode;
            fp.shared.hasGrain = grainTex ? 1 : 0;
            fp.shared.grainDepth = grainDepth;
            fp.shared.grainScale = grainScale;
            fp.shared.grainMode = grainMode;
            fp.shared.grade = grade;
            fp.shared.grainW = grainTexW;
            fp.shared.grainH = grainTexH;
            fp.shared.grainOffsetX = grainOffsetX;
            fp.shared.grainOffsetY = grainOffsetY;
            fp.shared.grainMovement = grainMovement;
            fp.shared.hasMask = maskTex ? 1 : 0;
            fp.shared.grainApply = grainApply;
            fp.shared.grainDetail = grainDetail;
            fp.shared.grainDepthMin = grainDepthMin;
            fp.shared.aliasedShape = aliasedShape;
            fp.regionW = bins.regionW;
            fp.regionH = bins.regionH;
            fp.tilesX = bins.tilesX;
            fp.binTile = bins.binTile;

            pass.Pipeline((__bridge id<MTLComputePipelineState>)fusedPs);
            pass.Bytes(&fp, sizeof(fp), 0);
            pass.Buffer([device newBufferWithBytes:fusedDabs.data()
                                            length:fusedDabs.size() * sizeof(FusedDab)
                                           options:MTLResourceStorageModeShared], 0, 1);
            pass.Buffer([device newBufferWithBytes:bins.ranges.data()
                                            length:bins.ranges.size() * sizeof(uint32_t)
                                           options:MTLResourceStorageModeShared], 0, 2);
            pass.Buffer([device newBufferWithBytes:bins.tileDabs.data()
                                            length:bins.tileDabs.size() * sizeof(uint32_t)
                                           options:MTLResourceStorageModeShared], 0, 3);
            pass.Dispatch(MTLSizeMake(bins.groupsX, bins.groupsY, 1), MTLSizeMake(kFusedDabTile, kFusedDabTile, 1));
            [encoder endEncoding];
            [cmdBuffer commit];
            return;
        }

        for (int i = 0; i < count; i++) {
            float cx = xs[i], cy = ys[i];
            float radius_i = sizes[i];
            float opacity_i = opacities[i];

            int minX = std::max(0, (int)(cx - radius_i));
            int minY = std::max(0, (int)(cy - radius_i));
            int maxX = std::min(width, (int)(cx + radius_i + 1));
            int maxY = std::min(height, (int)(cy + radius_i + 1));
            int regionW = maxX - minX;
            int regionH = maxY - minY;
            if (regionW <= 0 || regionH <= 0) continue;

            BrushStampParams params;
            params.x = cx;
            params.y = cy;
            params.radius = radius_i;
            params.hardness = hardness;
            params.r = r;
            params.g = g;
            params.b = b;
            params.a = a;
            params.opacity = opacity_i;
            params.blendMode = blendMode;
            params.width = width;
            params.height = height;
            params.originX = minX;
            params.originY = minY;
            params.renderingMode = renderingMode;
            params.hasGrain = grainTex ? 1 : 0;
            params.grainDepth = grainDepth;
            params.grainScale = grainScale;
            params.grainMode = grainMode;
            params.grade = grade;
            params.grainW = grainTexW;
            params.grainH = grainTexH;
            params.grainOffsetX = grainOffsetX;
            params.grainOffsetY = grainOffsetY;
            params.grainMovement = grainMovement;
            params.hasMask = maskTex ? 1 : 0;
            params.buildup = buildups ? buildups[i] : 0.0f;
            params.grainApply = grainApply;
            params.grainDetail = grainDetail;
            params.grainDepthMin = grainDepthMin;
            params.aliasedShape = aliasedShape;

            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (regionW + threadGroupSize.width - 1) / threadGroupSize.width,
                (regionH + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );
            pass.Dispatch(threadGroups, threadGroupSize);

            // Memory barrier between dispatches: overlapping dabs write to the
            // same read_write texture region. Without this, later dispatches may
            // read stale data from earlier ones within the same compute encoder.
            if (i < count - 1) {
                [encoder memoryBarrierWithScope:MTLBarrierScopeTextures];
            }
        }

        [encoder endEncoding];
        [cmdBuffer commit];
    }
}

void MetalRenderer::BrushStampTexturedBatch(void* texture, void* shapeTex, int count,
                                              const float* xs, const float* ys,
                                              const float* sizes, const float* opacities,
                                              const float* rotations,
                                              float hardness,
                                              float r, float g, float b, float a,
                                              int blendMode, int renderingMode,
                                              void* grainTex,
                                              float grainDepth, float grainScale,
                                              int grainMode, float grade,
                                              void* maskTex,
                                              float roundness, bool flipX, bool flipY,
                                              float grainOffsetX, float grainOffsetY,
                                              const float* buildups, int grainApply, float grainDetail, float grainDepthMin,
                                              const float* roundnesses, float grainMovement) {
    @autoreleasepool {
        if (!texture || !shapeTex || count <= 0) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        id<MTLTexture> shape = (__bridge id<MTLTexture>)shapeTex;
        int width = (int)[tex width];
        int height = (int)[tex height];

        int grainTexW = 0, grainTexH = 0;
        if (grainTex) {
            id<MTLTexture> grain = (__bridge id<MTLTexture>)grainTex;
            grainTexW = (int)[grain width];
            grainTexH = (int)[grain height];
        }

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_brushStampTexturedComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];
        [encoder setTexture:shape atIndex:1];
        if (grainTex) {
            id<MTLTexture> grain = (__bridge id<MTLTexture>)grainTex;
            [encoder setTexture:grain atIndex:2];
        }
        if (maskTex) {
            id<MTLTexture> mask = (__bridge id<MTLTexture>)maskTex;
            [encoder setTexture:mask atIndex:3];
        }

        struct BrushStampTexturedParams {
            float x, y;
            float radius;
            float hardness;
            float r, g, b, a;
            float opacity;
            int blendMode;
            int width, height;
            int originX, originY;
            float rotation;
            int shapeW, shapeH;
            int renderingMode;
            int hasGrain;
            float grainDepth;
            float grainScale;
            int grainMode;
            float grade;
            int grainW, grainH;
            float grainOffsetX, grainOffsetY;
            float grainMovement;
            int hasMask;
            float roundness;
            int flipX, flipY;
            float buildup;
            int grainApply;
            float grainDetail;
            float grainDepthMin;
        };

        int shapeW = (int)[shape width];
        int shapeH = (int)[shape height];

        // Fused batch (#767 finding 11): see BrushStampBatch. Float targets only.
        const MTLPixelFormat targetFormat = [tex pixelFormat];
        const bool floatTarget = targetFormat == MTLPixelFormatRGBA16Float ||
                                 targetFormat == MTLPixelFormatRGBA32Float;
        void* fusedPs = (count > 1 && floatTarget) ? FusedStampPipeline(true, FusedRoundMode((int)targetFormat)) : nullptr;
        if (fusedPs) {
            struct FusedTexturedDab { float x, y, radius, opacity, buildup, rotation, roundness; };
            std::vector<FusedTexturedDab> fusedDabs;
            std::vector<FusedDabRect> rects;
            fusedDabs.reserve(count);
            rects.reserve(count);
            for (int i = 0; i < count; i++) {
                FusedDabRect rect;
                if (!SingleDabRegion(xs[i], ys[i], sizes[i], width, height, rect)) continue;
                fusedDabs.push_back({xs[i], ys[i], sizes[i], opacities[i],
                                     buildups ? buildups[i] : 0.0f, rotations[i],
                                     roundnesses ? roundness * roundnesses[i] : roundness});
                rects.push_back(rect);
            }
            if (fusedDabs.empty()) {
                [encoder endEncoding];
                [cmdBuffer commit];
                return;
            }
            FusedDabBins bins = BinFusedDabs(rects);

            struct BrushStampTexturedFusedParams {
                BrushStampTexturedParams shared;
                int regionW, regionH;
                int tilesX;
                int binTile;
            };
            BrushStampTexturedFusedParams fp = {};
            fp.shared.hardness = hardness;
            fp.shared.r = r; fp.shared.g = g; fp.shared.b = b; fp.shared.a = a;
            fp.shared.blendMode = blendMode;
            fp.shared.width = width;
            fp.shared.height = height;
            fp.shared.originX = bins.originX;
            fp.shared.originY = bins.originY;
            fp.shared.shapeW = shapeW;
            fp.shared.shapeH = shapeH;
            fp.shared.renderingMode = renderingMode;
            fp.shared.hasGrain = grainTex ? 1 : 0;
            fp.shared.grainDepth = grainDepth;
            fp.shared.grainScale = grainScale;
            fp.shared.grainMode = grainMode;
            fp.shared.grade = grade;
            fp.shared.grainW = grainTexW;
            fp.shared.grainH = grainTexH;
            fp.shared.grainOffsetX = grainOffsetX;
            fp.shared.grainOffsetY = grainOffsetY;
            fp.shared.grainMovement = grainMovement;
            fp.shared.hasMask = maskTex ? 1 : 0;
            fp.shared.roundness = roundness;
            fp.shared.flipX = flipX ? 1 : 0;
            fp.shared.flipY = flipY ? 1 : 0;
            fp.shared.grainApply = grainApply;
            fp.shared.grainDetail = grainDetail;
            fp.shared.grainDepthMin = grainDepthMin;
            fp.regionW = bins.regionW;
            fp.regionH = bins.regionH;
            fp.tilesX = bins.tilesX;
            fp.binTile = bins.binTile;

            pass.Pipeline((__bridge id<MTLComputePipelineState>)fusedPs);
            pass.Bytes(&fp, sizeof(fp), 0);
            pass.Buffer([device newBufferWithBytes:fusedDabs.data()
                                            length:fusedDabs.size() * sizeof(FusedTexturedDab)
                                           options:MTLResourceStorageModeShared], 0, 1);
            pass.Buffer([device newBufferWithBytes:bins.ranges.data()
                                            length:bins.ranges.size() * sizeof(uint32_t)
                                           options:MTLResourceStorageModeShared], 0, 2);
            pass.Buffer([device newBufferWithBytes:bins.tileDabs.data()
                                            length:bins.tileDabs.size() * sizeof(uint32_t)
                                           options:MTLResourceStorageModeShared], 0, 3);
            // The kernel stages one chunk of a bin's dabs per group thread
            // (kFusedGroupThreads in the MSL), and a group must sit inside one bin.
            static_assert(kFusedDabTile * kFusedDabTile == 256, "kFusedGroupThreads in brushStampTexturedBatchFused");
            pass.Dispatch(MTLSizeMake(bins.groupsX, bins.groupsY, 1), MTLSizeMake(kFusedDabTile, kFusedDabTile, 1));
            [encoder endEncoding];
            [cmdBuffer commit];
            return;
        }

        for (int i = 0; i < count; i++) {
            float cx = xs[i], cy = ys[i];
            float radius_i = sizes[i];
            float opacity_i = opacities[i];
            float rotation_i = rotations[i];

            int minX = std::max(0, (int)(cx - radius_i));
            int minY = std::max(0, (int)(cy - radius_i));
            int maxX = std::min(width, (int)(cx + radius_i + 1));
            int maxY = std::min(height, (int)(cy + radius_i + 1));
            int regionW = maxX - minX;
            int regionH = maxY - minY;
            if (regionW <= 0 || regionH <= 0) continue;

            BrushStampTexturedParams params;
            params.x = cx;
            params.y = cy;
            params.radius = radius_i;
            params.hardness = hardness;
            params.r = r;
            params.g = g;
            params.b = b;
            params.a = a;
            params.opacity = opacity_i;
            params.blendMode = blendMode;
            params.width = width;
            params.height = height;
            params.originX = minX;
            params.originY = minY;
            params.rotation = rotation_i;
            params.shapeW = shapeW;
            params.shapeH = shapeH;
            params.renderingMode = renderingMode;
            params.hasGrain = grainTex ? 1 : 0;
            params.grainDepth = grainDepth;
            params.grainScale = grainScale;
            params.grainMode = grainMode;
            params.grade = grade;
            params.grainW = grainTexW;
            params.grainH = grainTexH;
            params.grainOffsetX = grainOffsetX;
            params.grainOffsetY = grainOffsetY;
            params.grainMovement = grainMovement;
            params.hasMask = maskTex ? 1 : 0;
            params.roundness = roundnesses ? roundness * roundnesses[i] : roundness;
            params.flipX = flipX ? 1 : 0;
            params.flipY = flipY ? 1 : 0;
            params.buildup = buildups ? buildups[i] : 0.0f;
            params.grainApply = grainApply;
            params.grainDetail = grainDetail;
            params.grainDepthMin = grainDepthMin;

            pass.Bytes(&params, sizeof(params), 0);

            MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
            MTLSize threadGroups = MTLSizeMake(
                (regionW + threadGroupSize.width - 1) / threadGroupSize.width,
                (regionH + threadGroupSize.height - 1) / threadGroupSize.height,
                1
            );
            pass.Dispatch(threadGroups, threadGroupSize);

            // Memory barrier between dispatches (same as BrushStampBatch)
            if (i < count - 1) {
                [encoder memoryBarrierWithScope:MTLBarrierScopeTextures];
            }
        }

        [encoder endEncoding];
        [cmdBuffer commit];
    }
}

void MetalRenderer::BrushSmudge(void* texture, float curX, float curY,
                                 float prevX, float prevY,
                                 float radius, float hardness,
                                 float strength, float opacity,
                                 void* maskTex) {
    @autoreleasepool {
        if (!texture) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        int width = (int)[tex width];
        int height = (int)[tex height];

        int minX = std::max(0, (int)(curX - radius));
        int minY = std::max(0, (int)(curY - radius));
        int maxX = std::min(width, (int)(curX + radius + 1));
        int maxY = std::min(height, (int)(curY + radius + 1));
        int regionW = maxX - minX;
        int regionH = maxY - minY;
        if (regionW <= 0 || regionH <= 0) return;

        // The source rect: every srcCoord the kernel can read, floor(prev +
        // delta) with |delta| <= radius, clamped to the canvas as the kernel
        // clamps it (a previous centre off the canvas reads its edge), plus a
        // pixel either side.
        const int srcMinX = std::clamp((int)std::floor(prevX - radius) - 1, 0, width - 1);
        const int srcMinY = std::clamp((int)std::floor(prevY - radius) - 1, 0, height - 1);
        const int srcMaxX = std::max(srcMinX + 1, std::min(width, (int)std::floor(prevX + radius) + 2));
        const int srcMaxY = std::max(srcMinY + 1, std::min(height, (int)std::floor(prevY + radius) + 2));
        const int srcW = srcMaxX - srcMinX;
        const int srcH = srcMaxY - srcMinY;
        id<MTLTexture> source = (__bridge id<MTLTexture>)_smudgeSourceTex;
        if (!source || (int)[source width] < srcW || (int)[source height] < srcH ||
            [source pixelFormat] != [tex pixelFormat]) {
            const int keepW = source ? std::max(srcW, (int)[source width]) : srcW;
            const int keepH = source ? std::max(srcH, (int)[source height]) : srcH;
            if (_smudgeSourceTex) CFRelease(_smudgeSourceTex);
            _smudgeSourceTex = nullptr;
            MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:[tex pixelFormat]
                width:keepW height:keepH mipmapped:NO];
            desc.usage = MTLTextureUsageShaderRead;
            desc.storageMode = MTLStorageModePrivate;
            id<MTLTexture> made = [device newTextureWithDescriptor:desc];
            if (!made) return;
            _smudgeSourceTex = (void*)CFBridgingRetain(made);
            source = made;
        }

        struct BrushSmudgeParams {
            float curX, curY;
            float prevX, prevY;
            float radius;
            float hardness;
            float strength;
            float opacity;
            int width, height;
            int originX, originY;
            int hasMask;
            int srcOriginX, srcOriginY;
        };

        BrushSmudgeParams params;
        params.curX = curX;
        params.curY = curY;
        params.prevX = prevX;
        params.prevY = prevY;
        params.radius = radius;
        params.hardness = hardness;
        params.strength = strength;
        params.opacity = opacity;
        params.width = width;
        params.height = height;
        params.originX = minX;
        params.originY = minY;
        params.hasMask = maskTex ? 1 : 0;
        params.srcOriginX = srcMinX;
        params.srcOriginY = srcMinY;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        // The canvas as it is before this dab, over the source rect (#780).
        id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
        [blit copyFromTexture:tex sourceSlice:0 sourceLevel:0
                 sourceOrigin:MTLOriginMake(srcMinX, srcMinY, 0)
                   sourceSize:MTLSizeMake(srcW, srcH, 1)
                    toTexture:source destinationSlice:0 destinationLevel:0
            destinationOrigin:MTLOriginMake(0, 0, 0)];
        [blit endEncoding];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_brushSmudgeComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];
        if (maskTex) {
            id<MTLTexture> mask = (__bridge id<MTLTexture>)maskTex;
            [encoder setTexture:mask atIndex:1];
        }
        [encoder setTexture:source atIndex:2];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (regionW + threadGroupSize.width - 1) / threadGroupSize.width,
            (regionH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );
        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        // Commit synchronously so the next smudge dab observes this one's writes.
        // Unlike BrushStampBatch (which uses in-encoder memoryBarrier), smudge
        // is called one dab at a time from BrushEngine; a fresh command buffer
        // per call is the simplest correctness guarantee.
        [cmdBuffer commit];
    }
}

void MetalRenderer::BrushStampWet(void* wetTex, void* coverageTex, void* pickupTex,
                                  void* pickupRefTex,
                                  void* wetSnapTex, void* depSnapTex, void* pickupSnapTex,
                                  void* shapeTex, void* grainTex, int grainW, int grainH,
                                  void* maskTex, const WetStampParams& p) {
    // wetTex = the dragged canvas (wetBase), coverageTex = the transparent
    // stroke buffer the deposit lands in (see IRenderer::BrushStampWet).
    @autoreleasepool {
        if (!wetTex || !coverageTex || !pickupTex || !pickupRefTex) return;
        if (!wetSnapTex || !depSnapTex || !pickupSnapTex) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || !_brushStampWetComputePipeline) return;

        id<MTLTexture> wet = (__bridge id<MTLTexture>)wetTex;
        id<MTLTexture> coverage = (__bridge id<MTLTexture>)coverageTex;
        id<MTLTexture> pickup = (__bridge id<MTLTexture>)pickupTex;
        id<MTLTexture> pickupRef = (__bridge id<MTLTexture>)pickupRefTex;
        id<MTLTexture> wetSnap = (__bridge id<MTLTexture>)wetSnapTex;
        id<MTLTexture> depSnap = (__bridge id<MTLTexture>)depSnapTex;
        id<MTLTexture> pickupSnap = (__bridge id<MTLTexture>)pickupSnapTex;
        int width = (int)[wet width];
        int height = (int)[wet height];
        if ((int)[coverage width] != width || (int)[coverage height] != height) return;
        const int bufSize = std::min((int)[pickup width], (int)[pickup height]);
        if (bufSize <= 0) return;
        if ((int)[pickupRef width] < bufSize || (int)[pickupRef height] < bufSize) return;
        // Dab-relative buffer, integer-aligned on the dab centre.
        const int bufOriginX = (int)std::lround(p.x) - bufSize / 2;
        const int bufOriginY = (int)std::lround(p.y) - bufSize / 2;

        // Square dab bounds, same arithmetic as BrushStampTextured so the D2D
        // twin covers exactly the same pixels.
        int minX = std::max(0, (int)(p.x - p.radius));
        int minY = std::max(0, (int)(p.y - p.radius));
        int maxX = std::min(width, (int)(p.x + p.radius + 1));
        int maxY = std::min(height, (int)(p.y + p.radius + 1));
        int regionW = maxX - minX;
        int regionH = maxY - minY;
        if (regionW <= 0 || regionH <= 0) return;

        struct BrushStampWetParams {
            float x, y;
            float prevX, prevY;
            float radius;
            float rotation;
            float hardness;
            float r, g, b, a;
            float opacity;
            float pull;
            float stampStrength;
            float pickup;
            float fresh;
            float deposit;
            float strokeOpacity;
            float blurRadius;
            int   bufSize;
            int   bufOriginX, bufOriginY;
            int   renderingMode;
            float buildup;
            float roundness;
            int   flipX, flipY;
            int   hasPrev;
            int   hasShape;
            int   shapeW, shapeH;
            int   hasGrain;
            int   grainW, grainH;
            float grainDepth;
            float grainScale;
            int   grainMode;
            float grade;
            int   grainApply;
            float grainDetail;
            float grainDepthMin;
            float grainOffsetX, grainOffsetY;
            float grainMovement;
            int   hasMask;
            int   width, height;
            int   originX, originY;
        };

        id<MTLTexture> shape = shapeTex ? (__bridge id<MTLTexture>)shapeTex : nil;

        BrushStampWetParams params;
        params.x = p.x;
        params.y = p.y;
        params.prevX = p.prevX;
        params.prevY = p.prevY;
        params.radius = p.radius;
        params.rotation = p.rotation;
        params.hardness = p.hardness;
        params.r = p.r;
        params.g = p.g;
        params.b = p.b;
        params.a = p.a;
        params.opacity = p.opacity;
        params.pull = p.pull;
        params.stampStrength = p.stampStrength;
        params.pickup = p.pickup;
        params.fresh = p.fresh;
        params.strokeOpacity = p.strokeOpacity;
        params.deposit = p.deposit;
        params.blurRadius = p.blurRadius;
        params.bufSize = bufSize;
        params.bufOriginX = bufOriginX;
        params.bufOriginY = bufOriginY;
        params.renderingMode = p.renderingMode;
        params.buildup = p.buildup;
        params.roundness = p.roundness;
        params.flipX = p.flipX ? 1 : 0;
        params.flipY = p.flipY ? 1 : 0;
        params.hasPrev = p.hasPrev ? 1 : 0;
        params.hasShape = shape ? 1 : 0;
        params.shapeW = shape ? (int)[shape width] : 0;
        params.shapeH = shape ? (int)[shape height] : 0;
        params.hasGrain = grainTex ? 1 : 0;
        params.grainW = grainW;
        params.grainH = grainH;
        params.grainDepth = p.grainDepth;
        params.grainScale = p.grainScale;
        params.grainMode = p.grainMode;
        params.grade = p.grade;
        params.grainApply = p.grainApply;
        params.grainDetail = p.grainDetail;
        params.grainDepthMin = p.grainDepthMin;
        params.grainOffsetX = p.grainOffsetX;
        params.grainOffsetY = p.grainOffsetY;
        params.grainMovement = p.grainMovement;
        params.hasMask = maskTex ? 1 : 0;
        params.width = width;
        params.height = height;
        params.originX = minX;
        params.originY = minY;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];

        // Snapshot the pre-dab state the neighbourhood taps read (see the
        // kernel). Blit the dab region + the blur margin of wet/coverage into
        // wetSnap/depSnap, and the whole pickup buffer into pickupSnap. Same
        // command buffer, before the compute encoder, so the copies complete
        // first. Margin = the box tap's max reach (k * stride) so no tap reads
        // outside the copied region.
        {
            int bk = std::min(4, (int)std::ceil(p.blurRadius));
            int bstride = std::max(1, (int)std::ceil(p.blurRadius / 4.0));
            int margin = (p.blurRadius > 0.0f) ? bk * bstride : 0;
            int bx0 = std::max(0, minX - margin);
            int by0 = std::max(0, minY - margin);
            int bx1 = std::min(width, maxX + margin);
            int by1 = std::min(height, maxY + margin);
            id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
            if (bx1 > bx0 && by1 > by0) {
                MTLOrigin o = MTLOriginMake(bx0, by0, 0);
                MTLSize s = MTLSizeMake(bx1 - bx0, by1 - by0, 1);
                [blit copyFromTexture:wet sourceSlice:0 sourceLevel:0
                         sourceOrigin:o sourceSize:s
                            toTexture:wetSnap destinationSlice:0 destinationLevel:0
                    destinationOrigin:o];
                [blit copyFromTexture:coverage sourceSlice:0 sourceLevel:0
                         sourceOrigin:o sourceSize:s
                            toTexture:depSnap destinationSlice:0 destinationLevel:0
                    destinationOrigin:o];
            }
            [blit copyFromTexture:pickup sourceSlice:0 sourceLevel:0
                     sourceOrigin:MTLOriginMake(0, 0, 0)
                       sourceSize:MTLSizeMake(bufSize, bufSize, 1)
                        toTexture:pickupSnap destinationSlice:0 destinationLevel:0
                destinationOrigin:MTLOriginMake(0, 0, 0)];
            [blit endEncoding];
        }

        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_brushStampWetComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:wet atIndex:0];
        [encoder setTexture:coverage atIndex:1];
        [encoder setTexture:pickup atIndex:2];
        [encoder setTexture:pickupRef atIndex:9];
        [encoder setTexture:wetSnap atIndex:6];
        [encoder setTexture:depSnap atIndex:7];
        [encoder setTexture:pickupSnap atIndex:8];
        if (shape) [encoder setTexture:shape atIndex:3];
        if (grainTex) {
            id<MTLTexture> grain = (__bridge id<MTLTexture>)grainTex;
            [encoder setTexture:grain atIndex:4];
        }
        if (maskTex) {
            id<MTLTexture> mask = (__bridge id<MTLTexture>)maskTex;
            [encoder setTexture:mask atIndex:5];
        }
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (regionW + threadGroupSize.width - 1) / threadGroupSize.width,
            (regionH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );
        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];
        // One command buffer per dab: the next dab's pull reads this one's
        // writes (see BrushSmudge).
        [cmdBuffer commit];
    }
}

void MetalRenderer::BrushClone(void* texture, void* sourceTex,
                                float curX, float curY,
                                float offX, float offY,
                                float radius, float hardness,
                                float opacity, void* maskTex) {
    @autoreleasepool {
        if (!texture || !sourceTex) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        id<MTLTexture> src = (__bridge id<MTLTexture>)sourceTex;
        int width = (int)[tex width];
        int height = (int)[tex height];

        int minX = std::max(0, (int)(curX - radius));
        int minY = std::max(0, (int)(curY - radius));
        int maxX = std::min(width, (int)(curX + radius + 1));
        int maxY = std::min(height, (int)(curY + radius + 1));
        int regionW = maxX - minX;
        int regionH = maxY - minY;
        if (regionW <= 0 || regionH <= 0) return;

        struct BrushCloneParams {
            float curX, curY;
            float offX, offY;
            float radius;
            float hardness;
            float opacity;
            int width, height;
            int srcWidth, srcHeight;
            int originX, originY;
            int hasMask;
        };

        BrushCloneParams params;
        params.curX = curX;
        params.curY = curY;
        params.offX = offX;
        params.offY = offY;
        params.radius = radius;
        params.hardness = hardness;
        params.opacity = opacity;
        params.width = width;
        params.height = height;
        params.srcWidth = (int)[src width];
        params.srcHeight = (int)[src height];
        params.originX = minX;
        params.originY = minY;
        params.hasMask = maskTex ? 1 : 0;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_brushCloneComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];
        [encoder setTexture:src atIndex:1];
        if (maskTex) {
            id<MTLTexture> mask = (__bridge id<MTLTexture>)maskTex;
            [encoder setTexture:mask atIndex:2];
        }
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (regionW + threadGroupSize.width - 1) / threadGroupSize.width,
            (regionH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );
        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        // Commit synchronously so the next clone dab observes this one's writes,
        // matching BrushSmudge's one-dab-per-command-buffer discipline.
        [cmdBuffer commit];
    }
}

void MetalRenderer::BrushHeal(void* texture, void* sourceTex, void* blurredTex,
                               float curX, float curY,
                               float offX, float offY,
                               float radius, float hardness,
                               float opacity, void* maskTex) {
    @autoreleasepool {
        if (!texture || !sourceTex || !blurredTex) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        id<MTLTexture> src = (__bridge id<MTLTexture>)sourceTex;
        id<MTLTexture> blur = (__bridge id<MTLTexture>)blurredTex;
        int width = (int)[tex width];
        int height = (int)[tex height];

        int minX = std::max(0, (int)(curX - radius));
        int minY = std::max(0, (int)(curY - radius));
        int maxX = std::min(width, (int)(curX + radius + 1));
        int maxY = std::min(height, (int)(curY + radius + 1));
        int regionW = maxX - minX;
        int regionH = maxY - minY;
        if (regionW <= 0 || regionH <= 0) return;

        struct BrushHealParams {
            float curX, curY;
            float offX, offY;
            float radius;
            float hardness;
            float opacity;
            int width, height;
            int srcWidth, srcHeight;
            int originX, originY;
            int hasMask;
        };

        BrushHealParams params;
        params.curX = curX;
        params.curY = curY;
        params.offX = offX;
        params.offY = offY;
        params.radius = radius;
        params.hardness = hardness;
        params.opacity = opacity;
        params.width = width;
        params.height = height;
        params.srcWidth = (int)[src width];
        params.srcHeight = (int)[src height];
        params.originX = minX;
        params.originY = minY;
        params.hasMask = maskTex ? 1 : 0;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_brushHealComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];
        [encoder setTexture:src atIndex:1];
        [encoder setTexture:blur atIndex:2];
        if (maskTex) {
            id<MTLTexture> mask = (__bridge id<MTLTexture>)maskTex;
            [encoder setTexture:mask atIndex:3];
        }
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (regionW + threadGroupSize.width - 1) / threadGroupSize.width,
            (regionH + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );
        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        // One dab per command buffer, matching BrushClone / BrushSmudge.
        [cmdBuffer commit];
    }
}

void MetalRenderer::PoissonHeal(void* texture, void* snapshotTex,
                                 float offX, float offY,
                                 int x0, int y0, int x1, int y1, int iterations) {
    @autoreleasepool {
        if (!texture || !snapshotTex || iterations <= 0) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        id<MTLTexture> snap = (__bridge id<MTLTexture>)snapshotTex;
        int width = (int)[tex width];
        int height = (int)[tex height];

        x0 = std::max(0, x0);
        y0 = std::max(0, y0);
        x1 = std::min(width - 1, x1);
        y1 = std::min(height - 1, y1);
        if (x1 - x0 < 2 || y1 - y0 < 2) return;

        MTLTextureDescriptor* desc =
            [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:[snap pixelFormat]
                                                               width:width height:height mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        desc.storageMode = MTLStorageModePrivate;
        id<MTLTexture> bufA = [device newTextureWithDescriptor:desc];
        id<MTLTexture> bufB = [device newTextureWithDescriptor:desc];
        if (!bufA || !bufB) return;

        struct PoissonHealParams {
            float offX, offY;
            int x0, y0, x1, y1;
            int width, height;
        };
        PoissonHealParams params;
        params.offX = offX; params.offY = offY;
        params.x0 = x0; params.y0 = y0; params.x1 = x1; params.y1 = y1;
        params.width = width; params.height = height;

        const int regionW = x1 - x0 + 1;
        const int regionH = y1 - y0 + 1;
        MTLSize tg = MTLSizeMake(16, 16, 1);
        MTLSize tgCount = MTLSizeMake((regionW + 15) / 16, (regionH + 15) / 16, 1);

        id<MTLComputePipelineState> pipeline =
            (__bridge id<MTLComputePipelineState>)_poissonHealStepComputePipeline;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];

        // Init bufA = snapshot (boundary + initial interior guess = destination).
        {
            id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
            [blit copyFromTexture:snap sourceSlice:0 sourceLevel:0
                     sourceOrigin:MTLOriginMake(0, 0, 0)
                       sourceSize:MTLSizeMake(width, height, 1)
                        toTexture:bufA destinationSlice:0 destinationLevel:0
                destinationOrigin:MTLOriginMake(0, 0, 0)];
            [blit endEncoding];
        }

        // Ping-pong Jacobi iterations. Successive compute encoders in one
        // command buffer serialize, giving correct read-after-write ordering.
        id<MTLTexture> a = bufA, b = bufB;
        for (int i = 0; i < iterations; i++) {
            MetalComputePass pass(cmdBuffer, *_kernels);
            id<MTLComputeCommandEncoder> enc = pass.encoder;
            pass.Pipeline(pipeline);
            [enc setTexture:a atIndex:0];
            [enc setTexture:b atIndex:1];
            [enc setTexture:snap atIndex:2];
            pass.Bytes(&params, sizeof(params), 0);
            pass.Dispatch(tgCount, tg);
            [enc endEncoding];
            id<MTLTexture> t = a; a = b; b = t;
        }

        // `a` now holds the final result; blit its bbox region into the layer.
        {
            id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
            [blit copyFromTexture:a sourceSlice:0 sourceLevel:0
                     sourceOrigin:MTLOriginMake(x0, y0, 0)
                       sourceSize:MTLSizeMake(regionW, regionH, 1)
                        toTexture:tex destinationSlice:0 destinationLevel:0
                destinationOrigin:MTLOriginMake(x0, y0, 0)];
            [blit endEncoding];
        }

        [cmdBuffer commit];
    }
}

void MetalRenderer::ApplyWetEdges(void* texture, float strength) {
    @autoreleasepool {
        if (!texture || !_wetEdgesComputePipeline) {
            NSLog(@"[WetEdges] SKIPPED: texture=%p pipeline=%p", texture, _wetEdgesComputePipeline);
            return;
        }
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        int width = (int)[tex width];
        int height = (int)[tex height];
        if (width <= 0 || height <= 0) return;

        // Scratch destination: the kernel samples neighbor pixels for edge
        // detection, so it can't use read_write on the same texture without
        // risking data races. We dispatch src→scratch, then blit scratch→src
        // to expose the result as an in-place modification.
        // This replaces the previous approach which did a full separable
        // Gaussian blur + compare. The Gaussian was the main bottleneck for
        // live-preview wetEdges — local neighbor sampling is O(5) reads per
        // pixel instead of O(20-30) for the blur.
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:[tex pixelFormat]
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.storageMode = MTLStorageModePrivate;
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> scratch = [device newTextureWithDescriptor:desc];
        if (!scratch) return;

        struct WetEdgesParams {
            int width, height;
            float strength;
            int pad;
            int originX, originY;
            int regionW, regionH;
        };

        WetEdgesParams params;
        params.width = width;
        params.height = height;
        params.strength = strength;
        params.pad = 0;
        params.originX = 0;
        params.originY = 0;
        params.regionW = width;
        params.regionH = height;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_wetEdgesComputePipeline;
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];      // src (read-only)
        [encoder setTexture:scratch atIndex:1];  // dst (write-only)
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize gridSize = MTLSizeMake(width, height, 1);
        pass.DispatchThreads(gridSize, threadGroupSize);
        [encoder endEncoding];

        // Blit the result back into the caller's texture so it appears
        // modified in-place (matches the public contract of ApplyWetEdges).
        id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
        [blit copyFromTexture:scratch
                  sourceSlice:0
                  sourceLevel:0
                 sourceOrigin:MTLOriginMake(0, 0, 0)
                   sourceSize:MTLSizeMake(width, height, 1)
                    toTexture:tex
             destinationSlice:0
             destinationLevel:0
            destinationOrigin:MTLOriginMake(0, 0, 0)];
        [blit endEncoding];

        // Async commit — Metal tracks cross-command-buffer dependencies.
        [cmdBuffer commit];
    }
}

void MetalRenderer::ApplyWetEdgesRegion(void* srcTex, void* dstTex, int x, int y, int w, int h,
                                        float strength) {
    @autoreleasepool {
        if (!srcTex || !dstTex || !_wetEdgesComputePipeline) return;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!commandQueue) return;
        id<MTLTexture> src = (__bridge id<MTLTexture>)srcTex;
        id<MTLTexture> dst = (__bridge id<MTLTexture>)dstTex;
        const int width = (int)[src width];
        const int height = (int)[src height];
        if ((int)[dst width] != width || (int)[dst height] != height) return;
        const int x0 = std::max(0, x), y0 = std::max(0, y);
        const int x1 = std::min(width, x + w), y1 = std::min(height, y + h);
        if (x1 <= x0 || y1 <= y0) return;

        struct WetEdgesParams {
            int width, height;
            float strength;
            int pad;
            int originX, originY;
            int regionW, regionH;
        };
        WetEdgesParams params;
        params.width = width;
        params.height = height;
        params.strength = strength;
        params.pad = 0;
        params.originX = x0;
        params.originY = y0;
        params.regionW = x1 - x0;
        params.regionH = y1 - y0;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_wetEdgesComputePipeline;
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline(pipeline);
        [encoder setTexture:src atIndex:0];
        [encoder setTexture:dst atIndex:1];
        pass.Bytes(&params, sizeof(params), 0);
        MTLSize tg = MTLSizeMake(16, 16, 1);
        pass.DispatchThreads(MTLSizeMake(params.regionW, params.regionH, 1), tg);
        [encoder endEncoding];
        [cmdBuffer commit];
    }
}

void MetalRenderer::ApplyBurntEdges(void* texture, float strength, int blendMode) {
    @autoreleasepool {
        if (!texture || !_burntEdgesComputePipeline || !_separableBlurComputePipeline) {
            NSLog(@"[BurntEdges] SKIPPED: texture=%p pipeline=%p blurPipeline=%p", texture, _burntEdgesComputePipeline, _separableBlurComputePipeline);
            return;
        }
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        int width = (int)[tex width];
        int height = (int)[tex height];
        if (width <= 0 || height <= 0) return;

        // Create blurred copy for overlap/concentration detection
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:[tex pixelFormat]
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.storageMode = MTLStorageModePrivate;
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> blurredTex = [device newTextureWithDescriptor:desc];
        if (!blurredTex) return;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
        [blit copyFromTexture:tex
                  sourceSlice:0
                  sourceLevel:0
                 sourceOrigin:MTLOriginMake(0, 0, 0)
                   sourceSize:MTLSizeMake(width, height, 1)
                    toTexture:blurredTex
             destinationSlice:0
             destinationLevel:0
            destinationOrigin:MTLOriginMake(0, 0, 0)];
        [blit endEncoding];

        void* savedCommandBuffer = _commandBuffer;
        _commandBuffer = (__bridge void*)cmdBuffer;
        float sigma = 3.0f + strength * 8.0f;
        int kernelRadius = (int)std::ceil(sigma * 2.5f);
        ApplySeparableBlur((__bridge void*)blurredTex, width, height, sigma, kernelRadius);

        struct BurntEdgesParams {
            int width, height;
            float strength;
            int blendMode;
            int originX, originY;
            int regionW, regionH;
        };

        BurntEdgesParams params;
        params.width = width;
        params.height = height;
        params.strength = strength;
        params.blendMode = blendMode;
        params.originX = 0;
        params.originY = 0;
        params.regionW = width;
        params.regionH = height;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_burntEdgesComputePipeline;
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];
        [encoder setTexture:blurredTex atIndex:1];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize gridSize = MTLSizeMake(width, height, 1);
        pass.DispatchThreads(gridSize, threadGroupSize);
        [encoder endEncoding];

        // Async commit — see note in ApplyWetEdges.
        [cmdBuffer commit];

        _commandBuffer = savedCommandBuffer;
    }
}

void* MetalRenderer::BlurTexture(void* texture, float sigma) {
    @autoreleasepool {
        if (!texture || !_separableBlurComputePipeline || sigma <= 0) {
            NSLog(@"[BlurTexture] SKIPPED: texture=%p pipeline=%p sigma=%.2f", texture, _separableBlurComputePipeline, sigma);
            return nullptr;
        }
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return nullptr;

        id<MTLTexture> src = (__bridge id<MTLTexture>)texture;
        int width = (int)[src width];
        int height = (int)[src height];
        if (width <= 0 || height <= 0) return nullptr;

        // Create a copy of the texture
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:[src pixelFormat]
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.storageMode = MTLStorageModePrivate;
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        id<MTLTexture> dst = [device newTextureWithDescriptor:desc];
        if (!dst) return nullptr;

        // Blit copy src → dst
        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
        [blit copyFromTexture:src
                  sourceSlice:0
                  sourceLevel:0
                 sourceOrigin:MTLOriginMake(0, 0, 0)
                   sourceSize:MTLSizeMake(width, height, 1)
                    toTexture:dst
             destinationSlice:0
             destinationLevel:0
            destinationOrigin:MTLOriginMake(0, 0, 0)];
        [blit endEncoding];

        // Apply separable blur on the copy
        void* savedCommandBuffer = _commandBuffer;
        _commandBuffer = (__bridge void*)cmdBuffer;

        int kernelRadius = (int)std::ceil(sigma * 2.5f);
        ApplySeparableBlur((__bridge void*)dst, width, height, sigma, kernelRadius);

        // Async commit — see note in ApplyWetEdges.
        [cmdBuffer commit];

        _commandBuffer = savedCommandBuffer;

        // Transfer ownership to caller (retain so ARC doesn't release it)
        return (__bridge_retained void*)dst;
    }
}

void* MetalRenderer::CopyTexture(void* texture) {
    @autoreleasepool {
        if (!texture) return nullptr;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return nullptr;

        id<MTLTexture> src = (__bridge id<MTLTexture>)texture;
        int width = (int)[src width];
        int height = (int)[src height];
        BOOL hasMipmaps = [src mipmapLevelCount] > 1;

        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:[src pixelFormat]
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:hasMipmaps];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> dst = [device newTextureWithDescriptor:desc];
        if (!dst) {
            NSLog(@"Failed to create copy texture");
            return nullptr;
        }

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];

        [blit copyFromTexture:src
                  sourceSlice:0
                  sourceLevel:0
                 sourceOrigin:MTLOriginMake(0, 0, 0)
                   sourceSize:MTLSizeMake(width, height, 1)
                    toTexture:dst
             destinationSlice:0
             destinationLevel:0
            destinationOrigin:MTLOriginMake(0, 0, 0)];

        // Regenerate mipmaps if the source had them
        if (hasMipmaps) {
            [blit generateMipmapsForTexture:dst];
        }

        [blit endEncoding];

        [cmdBuffer commit];

        return (__bridge_retained void*)dst;
    }
}

void* MetalRenderer::BuildMipChain(void* level0, const std::vector<void*>& authoredLevels) {
    @autoreleasepool {
        if (!level0) return nullptr;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return nullptr;

        id<MTLTexture> src = (__bridge id<MTLTexture>)level0;
        const NSUInteger width = [src width];
        const NSUInteger height = [src height];
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:[src pixelFormat]
            width:width
            height:height
            mipmapped:YES];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        const NSUInteger levels = desc.mipmapLevelCount;
        if (authoredLevels.size() + 1 > levels) return nullptr;

        // An authored level must be exactly its level's size and the chain's
        // format: a blit copies texels, it does not resample or convert.
        for (size_t i = 0; i < authoredLevels.size(); i++) {
            id<MTLTexture> lv = (__bridge id<MTLTexture>)authoredLevels[i];
            const NSUInteger want = i + 1;
            if (!lv || [lv pixelFormat] != [src pixelFormat]
                || [lv width] != MAX((NSUInteger)1, width >> want)
                || [lv height] != MAX((NSUInteger)1, height >> want)) {
                return nullptr;
            }
        }

        id<MTLTexture> dst = [device newTextureWithDescriptor:desc];
        if (!dst) return nullptr;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
        [blit copyFromTexture:src
                  sourceSlice:0
                  sourceLevel:0
                 sourceOrigin:MTLOriginMake(0, 0, 0)
                   sourceSize:MTLSizeMake(width, height, 1)
                    toTexture:dst
             destinationSlice:0
             destinationLevel:0
            destinationOrigin:MTLOriginMake(0, 0, 0)];
        GenerateMipmaps(blit, dst);
        // Authored levels replace generated ones, after the generation.
        for (size_t i = 0; i < authoredLevels.size(); i++) {
            id<MTLTexture> lv = (__bridge id<MTLTexture>)authoredLevels[i];
            [blit copyFromTexture:lv
                      sourceSlice:0
                      sourceLevel:0
                     sourceOrigin:MTLOriginMake(0, 0, 0)
                       sourceSize:MTLSizeMake([lv width], [lv height], 1)
                        toTexture:dst
                 destinationSlice:0
                 destinationLevel:i + 1
                destinationOrigin:MTLOriginMake(0, 0, 0)];
        }
        [blit endEncoding];
        [cmdBuffer commit];
        return (__bridge_retained void*)dst;
    }
}

void MetalRenderer::ClearTexture(void* texture, float r, float g, float b, float a) {
    @autoreleasepool {
        if (!texture) return;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue) return;

        id<MTLTexture> tex = (__bridge id<MTLTexture>)texture;
        int width = (int)[tex width];
        int height = (int)[tex height];

        struct BlankParams {
            float r, g, b, a;
            int width, height;
        };

        BlankParams params;
        params.r = fmax(0.0f, fmin(1.0f, r));
        params.g = fmax(0.0f, fmin(1.0f, g));
        params.b = fmax(0.0f, fmin(1.0f, b));
        params.a = fmax(0.0f, fmin(1.0f, a));
        params.width = width;
        params.height = height;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_clearTextureComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:tex atIndex:0];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (width + threadGroupSize.width - 1) / threadGroupSize.width,
            (height + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        [cmdBuffer commit];
    }
}

void* MetalRenderer::RotateTexture90(void* texture, bool clockwise) {
    @autoreleasepool {
        if (!texture || !_rotateTexture90ComputePipeline) return nullptr;

        id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
        NSUInteger inW = inputTex.width;
        NSUInteger inH = inputTex.height;
        BOOL hasMipmaps = [inputTex mipmapLevelCount] > 1;

        // Output has swapped dimensions (preserve mipmap state)
        MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:inputTex.pixelFormat
                                                                                       width:inH
                                                                                      height:inW
                                                                                   mipmapped:hasMipmaps];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        desc.storageMode = MTLStorageModePrivate;

        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLTexture> outputTex = [device newTextureWithDescriptor:desc];
        if (!outputTex) return nullptr;

        id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
        id<MTLCommandBuffer> cmdBuffer = [queue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_rotateTexture90ComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:inputTex atIndex:0];
        [encoder setTexture:outputTex atIndex:1];
        int cw = clockwise ? 1 : 0;
        pass.Bytes(&cw, sizeof(int), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize gridSize = MTLSizeMake(inH, inW, 1);  // output dimensions (swapped)
        pass.DispatchThreads(gridSize, threadGroupSize);
        [encoder endEncoding];

        if (hasMipmaps) {
            id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
            [blit generateMipmapsForTexture:outputTex];
            [blit endEncoding];
        }

        // No waitUntilCompleted: the queue is in-order and resources are
        // hazard-tracked, so later GPU consumers see the finished write, and
        // CPU readback paths (ReadTextureData) do their own sync. A wait here
        // fences the caller on ALL the work queued before it: on the stroke
        // commit path (layer thumbnail) that blocked pen-lift on the whole
        // commit's GPU backlog (#503 P0-A).
        [cmdBuffer commit];

        return (__bridge_retained void*)outputTex;
    }
}

void* MetalRenderer::ResizeTexture(void* texture, int newWidth, int newHeight) {
    @autoreleasepool {
        if (!texture || !_resizeTextureComputePipeline || newWidth <= 0 || newHeight <= 0) return nullptr;

        id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
        BOOL hasMipmaps = [inputTex mipmapLevelCount] > 1;

        MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:inputTex.pixelFormat
                                                                                       width:newWidth
                                                                                      height:newHeight
                                                                                   mipmapped:hasMipmaps];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        desc.storageMode = MTLStorageModePrivate;

        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLTexture> outputTex = [device newTextureWithDescriptor:desc];
        if (!outputTex) return nullptr;

        // Create sampler for bilinear filtering
        MTLSamplerDescriptor* samplerDesc = [[MTLSamplerDescriptor alloc] init];
        samplerDesc.minFilter = MTLSamplerMinMagFilterLinear;
        samplerDesc.magFilter = MTLSamplerMinMagFilterLinear;
        samplerDesc.sAddressMode = MTLSamplerAddressModeClampToEdge;
        samplerDesc.tAddressMode = MTLSamplerAddressModeClampToEdge;
        id<MTLSamplerState> sampler = [device newSamplerStateWithDescriptor:samplerDesc];

        // Into the thread's open compute batch when there is one: a buffer of
        // its own would commit, and so run, ahead of the batch's unwritten
        // work, which a native Blend's stretched input is (#945).
        const bool batchMode = (tl_computeBatch != nullptr);
        id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
        id<MTLCommandBuffer> cmdBuffer = batchMode
            ? (__bridge id<MTLCommandBuffer>)tl_computeBatch
            : [queue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_resizeTextureComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:inputTex atIndex:0];
        [encoder setTexture:outputTex atIndex:1];
        [encoder setSamplerState:sampler atIndex:0];

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize gridSize = MTLSizeMake(newWidth, newHeight, 1);
        pass.DispatchThreads(gridSize, threadGroupSize);
        [encoder endEncoding];

        if (hasMipmaps) {
            id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
            [blit generateMipmapsForTexture:outputTex];
            [blit endEncoding];
        }

        // No waitUntilCompleted: the queue is in-order and resources are
        // hazard-tracked, so later GPU consumers see the finished write, and
        // CPU readback paths (ReadTextureData) do their own sync. A wait here
        // fences the caller on ALL the work queued before it: on the stroke
        // commit path (layer thumbnail) that blocked pen-lift on the whole
        // commit's GPU backlog (#503 P0-A). A batch commits at its own end.
        if (!batchMode) [cmdBuffer commit];

        return (__bridge_retained void*)outputTex;
    }
}

// Combined Resize + Readback (single GPU submission)

bool MetalRenderer::ResizeAndReadTexture(void* texture, int newWidth, int newHeight, uint8_t* pixelData) {
    @autoreleasepool {
        if (!texture || !pixelData || !_resizeTextureComputePipeline || newWidth <= 0 || newHeight <= 0)
            return false;

        id<MTLTexture> inputTex = (__bridge id<MTLTexture>)texture;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !queue) return false;

        // Create private-storage resized texture (fast GPU access)
        MTLTextureDescriptor* resizedDesc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:inputTex.pixelFormat
            width:newWidth height:newHeight mipmapped:NO];
        resizedDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
        resizedDesc.storageMode = MTLStorageModePrivate;
        id<MTLTexture> resizedTex = [device newTextureWithDescriptor:resizedDesc];
        if (!resizedTex) return false;

        // Create shared-storage staging texture for CPU readback
        MTLTextureDescriptor* stagingDesc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
            width:(NSUInteger)newWidth height:(NSUInteger)newHeight mipmapped:NO];
        stagingDesc.storageMode = MTLStorageModeShared;
        stagingDesc.usage = MTLTextureUsageShaderRead;
        id<MTLTexture> staging = [device newTextureWithDescriptor:stagingDesc];
        if (!staging) return false;

        // Sampler for bilinear filtering during resize
        MTLSamplerDescriptor* samplerDesc = [[MTLSamplerDescriptor alloc] init];
        samplerDesc.minFilter = MTLSamplerMinMagFilterLinear;
        samplerDesc.magFilter = MTLSamplerMinMagFilterLinear;
        samplerDesc.sAddressMode = MTLSamplerAddressModeClampToEdge;
        samplerDesc.tAddressMode = MTLSamplerAddressModeClampToEdge;
        id<MTLSamplerState> sampler = [device newSamplerStateWithDescriptor:samplerDesc];

        // Single command buffer: resize compute + blit to staging
        id<MTLCommandBuffer> cmdBuffer = [queue commandBuffer];

        // Phase 1: Resize via compute shader
        MetalComputePass computePass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> compute = computePass.encoder;
        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_resizeTextureComputePipeline;
        computePass.Pipeline(pipeline);
        [compute setTexture:inputTex atIndex:0];
        [compute setTexture:resizedTex atIndex:1];
        [compute setSamplerState:sampler atIndex:0];
        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize gridSize = MTLSizeMake(newWidth, newHeight, 1);
        computePass.DispatchThreads(gridSize, threadGroupSize);
        [compute endEncoding];

        // Phase 2: Blit resized (private) → staging (shared)
        id<MTLBlitCommandEncoder> blit = [cmdBuffer blitCommandEncoder];
        [blit copyFromTexture:resizedTex sourceSlice:0 sourceLevel:0
                 sourceOrigin:MTLOriginMake(0, 0, 0)
                   sourceSize:MTLSizeMake((NSUInteger)newWidth, (NSUInteger)newHeight, 1)
                    toTexture:staging destinationSlice:0 destinationLevel:0
            destinationOrigin:MTLOriginMake(0, 0, 0)];
        [blit endEncoding];

        // ONE synchronization point
        [cmdBuffer commit];
        [cmdBuffer waitUntilCompleted];

        // Copy staging texture to CPU buffer
        NSUInteger bytesPerRow = (NSUInteger)newWidth * 4;
        [staging getBytes:pixelData bytesPerRow:bytesPerRow
               fromRegion:MTLRegionMake2D(0, 0, (NSUInteger)newWidth, (NSUInteger)newHeight)
              mipmapLevel:0];

        return true;
    }
}

// Custom Shader Compilation and Execution

IRenderer::ShaderResult MetalRenderer::CompileAndRunShader(
    const std::string& source,
    void* inputTexture,
    int width, int height,
    float paramX, float paramY, float paramZ, float paramW,
    const std::vector<void*>& additionalTextures,
    const std::vector<float>& userUniforms,
    ShaderOutputFormat outputFormat) {

    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;

        if (!device || !commandQueue || width <= 0 || height <= 0) {
            return { nullptr, "Invalid device, queue, or dimensions" };
        }

        // Hash the source for pipeline caching
        size_t sourceHash = std::hash<std::string>{}(source);

        // Look up cached pipeline
        id<MTLComputePipelineState> pipeline = nil;
        auto it = _customShaderPipelines.find(sourceHash);
        if (it != _customShaderPipelines.end()) {
            pipeline = (__bridge id<MTLComputePipelineState>)it->second;
        } else {
            // Compile the shader source
            NSError* error = nil;
            NSString* metalSource = [NSString stringWithUTF8String:source.c_str()];
            id<MTLLibrary> library = [device newLibraryWithSource:metalSource
                                                         options:nil
                                                           error:&error];
            if (!library) {
                std::string errMsg = "Shader compilation failed";
                if (error) {
                    errMsg = std::string([error.localizedDescription UTF8String]);
                }
                return { nullptr, errMsg };
            }

            // Find the kernel function
            id<MTLFunction> function = [library newFunctionWithName:@"shaderMain"];
            if (!function) {
                return { nullptr, "Kernel function 'shaderMain' not found in shader" };
            }

            // Create compute pipeline state
            pipeline = _kernels->Make(device, function, &error);
            if (!pipeline) {
                std::string errMsg = "Pipeline creation failed";
                if (error) {
                    errMsg = std::string([error.localizedDescription UTF8String]);
                }
                return { nullptr, errMsg };
            }

            // Cache the pipeline (retain for storage)
            _customShaderPipelines[sourceHash] = (__bridge_retained void*)pipeline;
        }

        // Create output texture (#429). RGBA8 default; RGBA16F for opt-in data
        // intermediates; MatchInput mirrors the input texture's format so a
        // transformer in a 16F chain doesn't re-quantize to 8-bit.
        MTLPixelFormat outFormat = MTLPixelFormatRGBA8Unorm;
        if (outputFormat == ShaderOutputFormat::RGBA16F) {
            outFormat = MTLPixelFormatRGBA16Float;
        } else if (outputFormat == ShaderOutputFormat::RGBA32F) {
            outFormat = MTLPixelFormatRGBA32Float;
        } else if (outputFormat == ShaderOutputFormat::MatchInput) {
            if (inputTexture) outFormat = ((__bridge id<MTLTexture>)inputTexture).pixelFormat;
            // Float wins (docs/design/height-precision.md rule 1): an extra
            // input wider than the main one widens the output, so Slope Blur's
            // slope or a Channel Math B keeps its float. An all-8-bit hop keeps
            // the input's own format, as before.
            for (void* extra : additionalTextures) {
                id<MTLTexture> t = (__bridge id<MTLTexture>)extra;
                if (t && MagerieFloatRank(t.pixelFormat) > MagerieFloatRank(outFormat)) outFormat = t.pixelFormat;
            }
        }
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:outFormat
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
        if (!outputTexture) {
            return { nullptr, "Failed to create output texture" };
        }

        // If no input texture provided, use a cached blank transparent one.
        // Cached BY SIZE (#503 P0-D): generators run at a handful of canvas
        // sizes, and the old per-dispatch alloc + calloc + upload cost ~12 MB
        // of traffic per call at 1024^2 — per Renderer2D playback frame in
        // the worst case. Metal read() out-of-bounds is undefined, so a 1x1
        // stand-in is NOT safe for the integer-coord inTex slot; full-size it is.
        id<MTLTexture> inputTex = nil;
        id<MTLTexture> inputTexSampled = nil;

        if (inputTexture) {
            inputTex = (__bridge id<MTLTexture>)inputTexture;
            inputTexSampled = inputTex;
        } else {
            const uint64_t blankKey = ((uint64_t)(uint32_t)width << 32) | (uint32_t)height;
            for (size_t i = 0; i < _blankShaderInputs.size(); i++) {
                if (_blankShaderInputs[i].first == blankKey) {
                    inputTex = (__bridge id<MTLTexture>)_blankShaderInputs[i].second;
                    // LRU touch: move the hit to the back.
                    auto hit = _blankShaderInputs[i];
                    _blankShaderInputs.erase(_blankShaderInputs.begin() + i);
                    _blankShaderInputs.push_back(hit);
                    break;
                }
            }
            if (!inputTex) {
                MTLTextureDescriptor* inputDesc = [MTLTextureDescriptor
                    texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                    width:(NSUInteger)width
                    height:(NSUInteger)height
                    mipmapped:NO];
                inputDesc.usage = MTLTextureUsageShaderRead;

                inputTex = [device newTextureWithDescriptor:inputDesc];
                if (!inputTex) {
                    return { nullptr, "Failed to create blank input texture" };
                }

                // Clear to transparent black (once per size, not per dispatch)
                uint8_t* zeros = (uint8_t*)calloc(width * height * 4, 1);
                [inputTex replaceRegion:MTLRegionMake2D(0, 0, width, height)
                            mipmapLevel:0
                              withBytes:zeros
                            bytesPerRow:width * 4];
                free(zeros);

                // A doc rarely uses more than a few generator sizes; beyond
                // the cap evict the least-recently used entry.
                if (_blankShaderInputs.size() >= 4) {
                    CFRelease(_blankShaderInputs.front().second);
                    _blankShaderInputs.erase(_blankShaderInputs.begin());
                }
                _blankShaderInputs.push_back({ blankKey, (__bridge_retained void*)inputTex });
            }
            inputTexSampled = inputTex;
        }

        // sampleInput()'s samplers: immutable driver objects, created once
        // instead of per dispatch (#503 P0-D). s0 clamps; s1 repeats, for a
        // kernel reading a tiling image round the edge (js/src/nodes/_kernel.ts).
        if (!_shaderSampler) _shaderSampler = (__bridge_retained void*)NewLinearSampler(device, MTLSamplerAddressModeClampToEdge);
        if (!_shaderRepeatSampler) _shaderRepeatSampler = (__bridge_retained void*)NewLinearSampler(device, MTLSamplerAddressModeRepeat);
        id<MTLSamplerState> sampler = (__bridge id<MTLSamplerState>)_shaderSampler;
        id<MTLSamplerState> repeatSampler = (__bridge id<MTLSamplerState>)_shaderRepeatSampler;

        // Params buffer: float4(paramX, paramY, paramZ, paramW)
        struct { float x, y, z, w; } params = { paramX, paramY, paramZ, paramW };

        // Encode compute command
        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        pass.Pipeline(pipeline);
        [encoder setTexture:inputTex atIndex:0];          // inTex (read)
        [encoder setTexture:inputTexSampled atIndex:1];   // inTexSampled (sample)
        [encoder setTexture:outputTexture atIndex:2];      // outTex (write)

        // Bind additional textures at slots 3+. Null slots fall back to a
        // cached 1x1 transparent texture (#503 P0-D) so the shader always has
        // something bound — otherwise Metal would sample undefined memory.
        for (size_t i = 0; i < additionalTextures.size(); i++) {
            id<MTLTexture> extraTex;
            if (additionalTextures[i]) {
                extraTex = (__bridge id<MTLTexture>)additionalTextures[i];
            } else {
                if (!_shaderFallbackTex) {
                    MTLTextureDescriptor* fbDesc = [MTLTextureDescriptor
                        texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                        width:1 height:1 mipmapped:NO];
                    fbDesc.usage = MTLTextureUsageShaderRead;
                    id<MTLTexture> fb = [device newTextureWithDescriptor:fbDesc];
                    uint8_t zero[4] = { 0, 0, 0, 0 };
                    [fb replaceRegion:MTLRegionMake2D(0, 0, 1, 1)
                          mipmapLevel:0
                            withBytes:zero
                          bytesPerRow:4];
                    _shaderFallbackTex = (__bridge_retained void*)fb;
                }
                extraTex = (__bridge id<MTLTexture>)_shaderFallbackTex;
            }
            [encoder setTexture:extraTex atIndex:(3 + i)];
        }

        [encoder setSamplerState:sampler atIndex:0];
        [encoder setSamplerState:repeatSampler atIndex:1];
        pass.Bytes(&params, sizeof(params), 0);

        // User-declared uniforms (packed as float4 slots) at buffer index 1.
        // Always bind at least a single zeroed slot so shaders that reference
        // _shaderUniforms compile/run even with no inputs connected.
        if (!userUniforms.empty()) {
            pass.Bytes(userUniforms.data(), userUniforms.size() * sizeof(float), 1);
        } else {
            float zeros[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
            pass.Bytes(zeros, sizeof(zeros), 1);
        }

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (width + threadGroupSize.width - 1) / threadGroupSize.width,
            (height + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        // No waitUntilCompleted (#503 P0-D): the queue is in-order and
        // hazard-tracked, so chained dispatches (the CCL loop's 257 iterations) and
        // later consumers see the finished write, and CPU readback paths sync
        // themselves. A wait per dispatch serializes every node kernel against the
        // CPU (a 10-filter chain pays 10 round-trips per param change); D3D11 never
        // blocks here. So a runtime GPU fault (device loss, a page fault) cannot fail
        // the call, as in D3D11: it is logged.
        [cmdBuffer addCompletedHandler:^(id<MTLCommandBuffer> cb) {
            if (cb.status == MTLCommandBufferStatusError) {
                fprintf(stderr, "[metal] CompileAndRunShader async GPU error: %s\n",
                    cb.error ? [[cb.error localizedDescription] UTF8String] : "unknown");
            }
        }];
        [cmdBuffer commit];

        return { (__bridge_retained void*)outputTexture, "" };
    }
}

// Per-key region statistics (#503)

bool MetalRenderer::ComputeKeyStats(void* keyMapTexture, int width, int height,
                                    std::vector<IRenderer::KeyStatsEntry>& outStats) {
    @autoreleasepool {
        if (!keyMapTexture || !_keyStatsComputePipeline || width <= 0 || height <= 0) return false;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !queue) return false;

        // Layout must match the computeKeyStats kernel: 2-cell header
        // [distinctCount, overflow] + 512 slots x 10 cells.
        constexpr uint32_t kSlots = 512;
        constexpr uint32_t kCells = 10;
        const size_t bufLen = (2 + kSlots * kCells) * sizeof(uint32_t);
        id<MTLBuffer> table = [device newBufferWithLength:bufLen
                                                  options:MTLResourceStorageModeShared];
        if (!table) return false;
        uint32_t* cells = (uint32_t*)table.contents;
        memset(cells, 0, bufLen);
        for (uint32_t s = 0; s < kSlots; s++) {
            uint32_t* slot = cells + 2 + s * kCells;
            slot[0] = 0xFFFFFFFFu;  // key sentinel (empty)
            slot[6] = 0xFFFFFFFFu;  // minX
            slot[7] = 0xFFFFFFFFu;  // minY
        }

        id<MTLCommandBuffer> cmdBuffer = [queue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;
        pass.Pipeline((__bridge id<MTLComputePipelineState>)_keyStatsComputePipeline);
        [encoder setTexture:(__bridge id<MTLTexture>)keyMapTexture atIndex:0];
        pass.Buffer(table, 0, 0);
        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            ((NSUInteger)width + 15) / 16, ((NSUInteger)height + 15) / 16, 1);
        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];
        [cmdBuffer commit];
        // The tiny table IS the readback: one bounded sync on ~20 KB replaces
        // the full-canvas ReadTextureData the floodFillTo* executors used.
        [cmdBuffer waitUntilCompleted];
        if (cmdBuffer.status == MTLCommandBufferStatusError) return false;

        if (cells[1] != 0) return false;  // probe overflow → caller falls back

        outStats.clear();
        outStats.reserve(cells[0]);
        for (uint32_t s = 0; s < kSlots; s++) {
            const uint32_t* slot = cells + 2 + s * kCells;
            if (slot[0] == 0xFFFFFFFFu) continue;
            IRenderer::KeyStatsEntry e;
            e.key = slot[0];
            e.count = slot[1];
            e.sumX = ((uint64_t)slot[3] << 32) | slot[2];
            e.sumY = ((uint64_t)slot[5] << 32) | slot[4];
            e.minX = slot[6];
            e.minY = slot[7];
            e.maxX = slot[8];
            e.maxY = slot[9];
            outStats.push_back(e);
        }
        return true;
    }
}

} // namespace magerie
