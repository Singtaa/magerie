// The checker, split out of MetalRenderer.mm: FillCheckerRect, the
// transparency checker an Image element draws under its texture (#1274), and
// GenerateCheckerboardTexture, the `gpu.createCheckerboardTexture` generator.
// The fill makes no texture: a quad in the gradient batch whose fragment
// (gradientFragmentShader, type 2) picks the cell under each pixel's centre.
// Its D2D twin is platform/windows/D2DRenderer+Checker.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>
#include <algorithm>

namespace magerie {

void MetalRenderer::FillCheckerRect(const Rect& rect, float cellWidth, float cellHeight,
                                    const Color& light, const Color& dark) {
    if (!_gradientPipelineState || !(cellWidth > 0.0f) || !(cellHeight > 0.0f)
        || !(rect.width > 0.0f) || !(rect.height > 0.0f)) return;

    RecordDebugDraw(rect, BatchType::Gradient);

    // Flush the other batches first to keep z-order, as the gradient fills do.
    if (!_texturedVertices.empty()) {
        FlushBatch();
        FlushSDFBatch();
        FlushGradientBatch();
        FlushTexturedBatch();
    } else {
        FlushBatch();
        FlushSDFBatch();
    }

    // The four corners under the current transform, as a textured quad's:
    // uv spans the rect, so the cells follow a scale, a flip or a rotation.
    Point p[4] = {
        _currentTransform.Transform(Point(rect.x, rect.y)),
        _currentTransform.Transform(Point(rect.x + rect.width, rect.y)),
        _currentTransform.Transform(Point(rect.x + rect.width, rect.y + rect.height)),
        _currentTransform.Transform(Point(rect.x, rect.y + rect.height)),
    };
    for (Point& q : p) {
        q.x *= _scale;
        q.y *= _scale;
    }
    float minX = p[0].x, minY = p[0].y, maxX = p[0].x, maxY = p[0].y;
    for (const Point& q : p) {
        minX = std::min(minX, q.x); maxX = std::max(maxX, q.x);
        minY = std::min(minY, q.y); maxY = std::max(maxY, q.y);
    }

    // radiusParams carries the cells across and down; colour 0 is the light
    // cell, colour 1 the dark.
    const float cellsX = rect.width / cellWidth;
    const float cellsY = rect.height / cellHeight;
    const float aL = light.a * _currentOpacity;
    const float aD = dark.a * _currentOpacity;
    const float uv[4][2] = { {0.0f, 0.0f}, {1.0f, 0.0f}, {1.0f, 1.0f}, {0.0f, 1.0f} };

    uint32_t base = static_cast<uint32_t>(_gradientVertices.size());
    for (int i = 0; i < 4; i++) {
        _gradientVertices.push_back(GradientVertex{
            p[i].x, p[i].y, uv[i][0], uv[i][1], minX, minY, maxX - minX, maxY - minY,
            0.0f, 2.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, cellsX, cellsY,
            light.r, light.g, light.b, aL, dark.r, dark.g, dark.b, aD});
    }
    _gradientIndices.push_back(base);
    _gradientIndices.push_back(base + 1);
    _gradientIndices.push_back(base + 2);
    _gradientIndices.push_back(base);
    _gradientIndices.push_back(base + 2);
    _gradientIndices.push_back(base + 3);
}

void* MetalRenderer::GenerateCheckerboardTexture(int width, int height, int cellSize,
                                                  const Color& lightColor, const Color& darkColor) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || width <= 0 || height <= 0 || cellSize <= 0) return nullptr;

        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
        if (!outputTexture) return nullptr;

        struct CheckerboardParams {
            int width, height, cellSize, pad;
            float lr, lg, lb, la;
            float dr, dg, db, da;
        };

        CheckerboardParams params;
        params.width = width;
        params.height = height;
        params.cellSize = cellSize;
        params.pad = 0;
        params.lr = lightColor.r; params.lg = lightColor.g; params.lb = lightColor.b; params.la = lightColor.a;
        params.dr = darkColor.r;  params.dg = darkColor.g;  params.db = darkColor.b;  params.da = darkColor.a;

        id<MTLCommandBuffer> cmdBuffer = [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_checkerboardComputePipeline;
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
        [cmdBuffer waitUntilCompleted];

        return (__bridge_retained void*)outputTexture;
    }
}

} // namespace magerie
