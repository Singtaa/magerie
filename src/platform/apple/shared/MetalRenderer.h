#pragma once

#include "renderer/IRenderer.h"
#include "platform/apple/shared/MetalBufferPool.h"
#include "platform/apple/shared/MetalCompute.h"
#include "renderer/BlurPlan.h"
#include <vector>
#include <list>
#include <stack>
#include <unordered_map>
#include <memory>

#ifdef __OBJC__
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#else
typedef void* id;
#endif

namespace magerie {

// Batch type for debug visualization
enum class BatchType {
    Regular,   // No borderRadius - uses regular vertex batch
    SDF,       // Has borderRadius - uses SDF batch
    Gradient,  // Uses gradient batch
    Textured   // Text or images
};

// Debug info for a single draw call
struct DebugDrawInfo {
    Rect bounds;
    Mat3 transform;
    BatchType batchType;
    int drawOrder;
};

struct Vertex {
    float x, y;
    float r, g, b, a;
};

struct TexturedVertex {
    float x, y;
    float u, v;
    float r, g, b, a;
};

struct SDFVertex {
    float x, y;           // position
    float r, g, b, a;     // color
    float rectX, rectY, rectW, rectH;  // rect bounds (untransformed)
    float cornerRadiusTL, borderWidth, blurRadius, renderMode;  // shape params
    float invM00, invM01, invM10, invM11;  // inverse transform matrix (2x2)
    float centerX, centerY;  // transform center
    float cornerRadiusTR, cornerRadiusBR;  // per-corner radii (was pad1, pad2)
    float cornerRadiusBL, sdfPad1, sdfPad2, sdfPad3;  // per-corner BL + padding
};

struct SdfClipRect {
    float x, y, width, height;
    float cornerRadius;
    float _pad1 = 0, _pad2 = 0, _pad3 = 0;
};

struct GradientVertex {
    float x, y;           // position
    float u, v;           // UV coordinates (0-1 normalized within rect)
    float rectX, rectY, rectW, rectH;  // rect bounds for SDF
    float cornerRadiusTL; // per-corner: top-left (was cornerRadius)
    float gradientType;   // 0 = linear, 1 = radial, 2 = checker (radiusX/Y = cells across/down)
    float cornerRadiusTR, cornerRadiusBR; // per-corner radii
    float angle;          // linear: rotation angle in radians
    float centerX, centerY;  // radial center
    float cornerRadiusBL; // per-corner: bottom-left
    float radiusX, radiusY;  // radial params
    // Gradient stops (2 colors for now - can be extended)
    float r0, g0, b0, a0; // start/center color
    float r1, g1, b1, a1; // end/edge color
};

// Render passes a target opened in its current and its previous use (a frame
// for the drawable's target, an acquisition for a compositing set): the pass
// predicted to be its last attaches the resolve texture (#934).
struct TargetPasses {
    int previous = 0;
    int current = 0;
    void Roll() { previous = current; current = 0; }
};

// Offscreen texture set for compositing layers (group opacity)
struct CompositingTextureSet {
    void* msaaTexture = nullptr;    // BGRA8Unorm, MSAA, RenderTarget
    void* resolveTexture = nullptr; // BGRA8Unorm, non-MSAA, ShaderRead | RenderTarget
    void* stencilTexture = nullptr; // Stencil8, MSAA, RenderTarget
    int width = 0, height = 0;     // Pixel dimensions
    int idleFrames = -1;            // -1 = in use, 0+ = frames since last use
    TargetPasses passes;
};

// Saved state when entering a compositing layer
struct CompositingLayerState {
    CompositingTextureSet* textureSet = nullptr;
    void* savedMSAATexture = nullptr;
    void* savedStencilTexture = nullptr;
    int savedWidth = 0, savedHeight = 0;
    bool savedFrameCleared = false;
    void* savedResolveTexture = nullptr;
    bool savedClearTransparent = false;
    Rect savedCurrentClip;
    bool savedHasClip = false;
    std::vector<Rect> savedClipStack;
    int savedStencilRefValue = 0;
    std::vector<int> savedRoundedClipStack;
    std::vector<SdfClipRect> savedSdfClipStack;
    Mat3 savedTransform;
    float savedOpacity = 1.0f;      // Parent's _currentOpacity at push time
    float elementOpacity = 1.0f;    // The opacity param passed to PushCompositingLayer
    float blurRadius = 0.0f;       // Gaussian blur radius for content
    float backdropBlurRadius = 0.0f; // Gaussian blur radius for backdrop
    bool backdropBlurFrozen = false; // When true, cache the blurred backdrop and reuse
    void* maskTexture = nullptr;    // Layer mask (#638): rgb = a = coverage
    Rect screenBounds;
    /** The layer's bounds in screen space BEFORE clamping to the viewport and
     *  the active clip (#638). The caller's mask covers THIS rect, so the mask
     *  mapping is computed against it; using the clamped `screenBounds`
     *  stretched the mask the moment a frame hung off an edge, which on a real
     *  board is most of the time. */
    Rect maskBounds;
    /** Blend mode (#642): a BlendTextures code, 0 = normal. When set, the
     *  backdrop under `screenBounds` is captured at PUSH (it is what the layer
     *  will blend against, and it has to be read before the layer's own
     *  content covers it) and released at pop. */
    int blendMode = 0;
    void* backdropTexture = nullptr;
    bool degenerate = false; // True if bounds were zero-area (fallback to PushOpacity)
};

class MetalRenderer : public IRenderer {
    void* _device;           // id<MTLDevice>
    void* _commandQueue;     // id<MTLCommandQueue>
    void* _pipelineState;    // id<MTLRenderPipelineState>
    void* _texturedPipelineState; // id<MTLRenderPipelineState> for textured quads
    void* _linearSamplerState = nullptr;  // id<MTLSamplerState> for bilinear filtering
    void* _nearestSamplerState = nullptr; // id<MTLSamplerState> for nearest-neighbor (pixel-art zoom)
    void* _sdfPipelineState; // id<MTLRenderPipelineState> for SDF shapes
    void* _gradientPipelineState; // id<MTLRenderPipelineState> for gradients
    void* _metalLayer;       // CAMetalLayer*; null for a headless renderer (no view)
    void* _currentDrawable;  // id<CAMetalDrawable>; null in a headless frame
    // A --test run's window drawables, every one a frame drew into, held
    // weakly (an NSHashTable): the GPU reading leaves the layer's pool out
    // (#1426, MetalRenderer+Memory.mm). Null outside --test.
    void* _drawableTexturesForTests = nullptr;
    void* _heldDrawablesForTests = nullptr;   // NSMutableArray, HoldDrawablesForTests
    // The texture this frame draws into: the drawable's (borrowed) or, with no
    // layer, _offscreenTarget. Non-null exactly while a frame is open.
    void* _frameTarget = nullptr;   // id<MTLTexture>
    void* _offscreenTarget = nullptr;   // id<MTLTexture>, owned: a headless renderer's frame target
    void* _commandBuffer;    // id<MTLCommandBuffer>
    void* _msaaTexture;      // id<MTLTexture> for MSAA rendering
    void* _stencilTexture;   // id<MTLTexture> for stencil clipping
    void* _readbackTexture;  // id<MTLTexture> for CPU readback (screenshot/pixel reading)
    void* _stencilPipelineState;  // id<MTLRenderPipelineState> for writing to stencil
    void* _depthStencilStateWrite;  // id<MTLDepthStencilState> for writing stencil
    void* _depthStencilStateTest;   // id<MTLDepthStencilState> for testing stencil
    void* _depthStencilStateNone;   // id<MTLDepthStencilState> for no stencil test
    void* _noiseComputePipeline;    // id<MTLComputePipelineState> for noise generation
    void* _gradientComputePipeline; // id<MTLComputePipelineState> for gradient generation
    void* _blendComputePipeline;    // id<MTLComputePipelineState> for texture blending
    void* _blendMaskedComputePipeline; // id<MTLComputePipelineState> for masked texture blending
    void* _blendRegionComputePipeline; // id<MTLComputePipelineState> for region blend (in-place)
    void* _blendMaskedRegionComputePipeline; // id<MTLComputePipelineState> for masked blend over a rect, in place (#452)
    void* _compositeLayersComputePipeline; // id<MTLComputePipelineState> for N-layer one-shot composite (#199 step 3)
    void* _blitTextureComputePipeline;       // id<MTLComputePipelineState> for src-rect → dst-rect blit (Phase 5 lift/commit)
    void* _blitTextureMaskedComputePipeline; // id<MTLComputePipelineState> for masked src-rect → dst-rect blit
    void* _blitTextureAffineComputePipeline; // id<MTLComputePipelineState> for affine src → dst-rect blit (rotated commit)
    void* _blurComputePipeline;     // id<MTLComputePipelineState> for blur filter
    void* _sharpenComputePipeline;  // id<MTLComputePipelineState> for sharpen filter
    void* _colorAdjustComputePipeline; // id<MTLComputePipelineState> for color adjustments
    void* _transformComputePipeline; // id<MTLComputePipelineState> for geometric transforms
    void* _levelsComputePipeline;    // id<MTLComputePipelineState> for levels adjustment
    void* _maskComputePipeline;      // id<MTLComputePipelineState> for mask application
    void* _compositeComputePipeline; // id<MTLComputePipelineState> for alpha compositing
    void* _sdfShapeComputePipeline;  // id<MTLComputePipelineState> for SDF shape generation
    void* _blankComputePipeline;     // id<MTLComputePipelineState> for blank texture creation
    void* _brushStampComputePipeline; // id<MTLComputePipelineState> for brush stamp
    // Fused dab batches, one dispatch per batch (#767): [textured][round mode],
    // each specialised by its rounding mode (FusedRoundMode), built on first use.
    void* _fusedStampPipelines[2][4] = {};
    void* FusedStampPipeline(bool textured, int roundMode);
    void* _storeRoundingProbeComputePipeline = nullptr; // float-store rounding probe (#767)
    StoreRoundingProbe _storeProbe;            // measured at init, per device
    void* _storeProbeDevice = nullptr;         // the device _storeProbe describes
    bool _forceFusedRoundFence = false;        // tests: SetForceFusedRoundFenceForTests
    void ProbeStoreRounding();
    // How the fused stamp rounds between dabs on a target of this format:
    // 0 = texture round trip (fence), 1 = toward zero, 2 = nearest even, 3 = none.
    int FusedRoundMode(int pixelFormat);
    void* _brushStampTexturedComputePipeline; // id<MTLComputePipelineState> for textured brush stamp
    void* _brushSmudgeComputePipeline; // id<MTLComputePipelineState> for smudge dab (in-place read+write)
    // id<MTLTexture>: the smudge dab's source rect, copied before its dispatch
    // (#780). Reused across dabs; grown on demand, remade on a format change.
    void* _smudgeSourceTex = nullptr;
    void* _brushStampWetComputePipeline; // id<MTLComputePipelineState> for the wet-mix dab (soften + pull + deposit)
    void* _brushCloneComputePipeline; // id<MTLComputePipelineState> for clone-stamp dab (separate source texture)
    void* _brushHealComputePipeline; // id<MTLComputePipelineState> for healing dab (tone-matched clone)
    void* _poissonHealStepComputePipeline; // id<MTLComputePipelineState> for one Poisson Jacobi step
    void* _clearTextureComputePipeline; // id<MTLComputePipelineState> for texture clear
    void* _rotateTexture90ComputePipeline; // id<MTLComputePipelineState> for 90° rotation
    void* _resizeTextureComputePipeline;   // id<MTLComputePipelineState> for texture resize
    void* _keyStatsComputePipeline = nullptr;  // id<MTLComputePipelineState> for per-key region stats (#503)
    void* _histogramComputePipeline = nullptr;  // id<MTLComputePipelineState> for 256-bin histogram (#508)
    void* _histogramRangeBinsComputePipeline = nullptr;   // histogramRangeBins (#1305)
    void* _histogramRangeStatsComputePipeline = nullptr;  // histogramRangeStats (#1305)
    void* _histogramMatchTableComputePipeline = nullptr;  // histogramMatchTable (Match Histogram)
    void* _labelInitComputePipeline = nullptr;    // labelInit (Flood Fill's regions)
    void* _labelUniteComputePipeline = nullptr;   // labelUnite
    void* _labelWriteComputePipeline = nullptr;   // labelWrite
    void* _keyRegionsClearComputePipeline = nullptr;   // keyRegionsClear (#1306)
    void* _keyRegionsInsertComputePipeline = nullptr;  // keyRegionsInsert
    void* _keyRegionsValueComputePipeline = nullptr;   // keyRegionsValue
    void* _keyRegionsWriteComputePipeline = nullptr;   // keyRegionsWrite
    void* _separableBlurComputePipeline;   // id<MTLComputePipelineState> for inline separable blur
    void* _blurDownsampleComputePipeline = nullptr;  // ApplyBlur past a large radius: box down
    void* _blurUpsampleComputePipeline = nullptr;    // and the B-spline back up
    void* _blurTiledComputePipeline = nullptr;       // ApplyBlur's separable passes, staged per group
    void* _blurTiledInPlaceComputePipeline = nullptr;  // and the same pass in place
    void* _invertComputePipeline;          // id<MTLComputePipelineState> for invert filter
    void* _expandAlphaMaskComputePipeline = nullptr;  // R8 alpha -> RGBA8 (a, a, a, a) mask (#1100)
    void* _thresholdComputePipeline;       // id<MTLComputePipelineState> for threshold filter
    void* _cropComputePipeline;            // id<MTLComputePipelineState> for crop filter
    void* _cropExtendComputePipeline;      // id<MTLComputePipelineState> for crop/extend
    void* _channelSplitComputePipeline;    // id<MTLComputePipelineState> for channel split
    void* _channelMergeComputePipeline;    // id<MTLComputePipelineState> for channel merge
    void* _tileComputePipeline;            // id<MTLComputePipelineState> for tile
    void* _gradientMapComputePipeline;     // id<MTLComputePipelineState> for gradient map
    void* _floodFillRandomGrayscaleComputePipeline; // id<MTLComputePipelineState> for flood-fill random grayscale
    void* _scatterComputePipeline;                  // id<MTLComputePipelineState> for scatter (N stamps -> image + ID)
    void* _scatterAngleComputePipeline;             // id<MTLComputePipelineState>: each copy's angle from a map (#1396)
    void* _scatterBoundsComputePipeline;            // id<MTLComputePipelineState>: each copy's cull box and keep, once
    void* _scatterPlaceComputePipeline;             // id<MTLComputePipelineState>: the Mask picks where each copy lands
    void* _particlesComputePipeline;                // id<MTLComputePipelineState> for particles (analytic spray -> image + ID)
    void* _hslAdjustComputePipeline;       // id<MTLComputePipelineState> for HSL adjust
    void* _warpComputePipeline;            // id<MTLComputePipelineState> for warp
    void* _checkerboardComputePipeline;    // id<MTLComputePipelineState> for checkerboard
    void* _wetEdgesComputePipeline;        // id<MTLComputePipelineState> for wet edges effect
    void* _burntEdgesComputePipeline;      // id<MTLComputePipelineState> for burnt edges effect
    void* _computeLibrary;           // id<MTLLibrary> unified compute shader library

    // Cache for user-compiled shader pipelines (source hash → pipeline state)
    std::unordered_map<size_t, void*> _customShaderPipelines;

    // #503 P0-D: cached objects for the custom-shader dispatch hot path
    // (every node kernel goes through CompileAndRunShader on every relevant
    // param change). Blank generator inputs are cached BY SIZE because Metal
    // read() out-of-bounds is undefined, so a 1x1 stand-in is only safe for
    // the sampled slot, not the integer-coord read slot.
    std::vector<std::pair<uint64_t, void*>> _blankShaderInputs;  // (w<<32|h → id<MTLTexture>), LRU capped
    void* _shaderFallbackTex = nullptr;   // id<MTLTexture> 1x1 transparent (extra-slot fallback)
    void* _shaderSampler = nullptr;       // id<MTLSamplerState> linear/clamp for sampleInput()
    void* _shaderRepeatSampler = nullptr; // id<MTLSamplerState> linear/repeat at s1 (kernel edges wrap)

    int _actualSampleCount = 4;  // Sample count every render target and pipeline uses now
    int _msaaSampleCount = 4;    // The device's best MSAA count; _actualSampleCount is 1 while exact
    // Every render pipeline's descriptor, kept so SetExactRendering can rebuild
    // the pipeline at another sample count: (retained MTLRenderPipelineDescriptor*,
    // the member holding the pipeline).
    std::vector<std::pair<void*, void**>> _sampleCountedPipelines;
    int _stencilRefValue = 0;  // Current stencil reference value for nested clips

    std::vector<Vertex> _vertices;
    std::vector<uint32_t> _indices;
    std::vector<SDFVertex> _sdfVertices;
    std::vector<uint32_t> _sdfIndices;
    std::vector<GradientVertex> _gradientVertices;
    std::vector<uint32_t> _gradientIndices;

    // Textured quad batch accumulation
    std::vector<TexturedVertex> _texturedVertices;
    std::vector<uint32_t> _texturedIndices;
    void* _currentBatchTexture = nullptr;  // id<MTLTexture> for current batch
    bool _currentBatchLuminanceAsAlpha = false;
    // Resolved nearest-vs-linear for the current textured batch (#336). Part of
    // the batch key: a quad whose resolved filter differs flushes first.
    bool _currentBatchNearest = false;

    int _width = 800;
    int _height = 600;
    float _scale = 1.0f;

    // std::vector instead of std::stack (which defaults to std::deque with
    // chunked allocation). Push/pop maps to push_back/pop_back, top to back.
    // Reserved at construction time so a typical scene depth allocates
    // nothing (a 300-element tree pushes ~1500 entries a frame).
    std::vector<Rect> _clipStack;
    std::vector<Mat3> _transformStack;
    std::vector<Point> _transformOriginStack;  // Transform origin for nested transforms
    std::vector<float> _opacityStack;
    Mat3 _currentTransform;
    Point _currentTransformOrigin;  // World-space center of current transform
    bool _hasNonIdentityTransform = false;  // Whether current transform is non-identity
    float _currentOpacity = 1.0f;
    bool _frameCleared = false;
    // The render encoder the batch flushes share while they draw into the
    // same target (docs/architecture.md "Frame Pass Encoders"). Its store
    // action is decided when it ends: resolve into _currentResolveTexture
    // when that is the target's last pass, otherwise store.
    void* _openRenderEncoder = nullptr;   // id<MTLRenderCommandEncoder>, retained
    void* _openRenderTarget = nullptr;    // the texture it draws into
    void* _openRenderResolve = nullptr;   // its resolve attachment, or null
    TargetPasses _framePasses;            // the drawable's target
    void* _currentResolveTexture = nullptr;  // where the current target resolves
    bool _clearTransparent = false;       // the current target is a compositing layer
    Rect _currentClip;  // Current effective clip rect (intersection of all in stack)
    bool _hasClip = false;  // Whether clipping is active
    std::vector<int> _roundedClipStack;  // Track stencil ref values for nested rounded clips
    std::vector<SdfClipRect> _sdfClipStack;  // SDF-based rounded clip stack (replaces stencil clipping)

    // Retained layers (#1116, MetalRenderer+Retained.mm): per key, the
    // device pixels a picture holds, in a single-sample texture the size of
    // the frame target, and the clip it was kept under.
    struct RetainedLayer {
        void* texture = nullptr;  // id<MTLTexture>, retained
        int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
        bool hasClip = false;
        Rect clip;
        uint64_t lastFrame = 0;
    };
    std::unordered_map<uint64_t, RetainedLayer> _retainedLayers;
    uint64_t _retainFrame = 0;  // rendered frames, for releasing idle pictures

    // Compositing layer pool and state
    std::list<CompositingTextureSet> _compositingPool;
    std::vector<CompositingLayerState> _compositingStack;

    // Frozen backdrop blur cache: element pointer → (blurred texture, width, height)
    struct FrozenBackdrop {
        void* texture = nullptr;  // id<MTLTexture>
        int width = 0;
        int height = 0;
    };
    std::unordered_map<const void*, FrozenBackdrop> _frozenBackdropCache;
    const void* _currentFrozenKey = nullptr;  // Set during PushCompositingLayer for PopCompositingLayer

    // Debug visualization
    DebugMode _debugMode = DebugMode::None;
    std::vector<DebugDrawInfo> _debugDrawCalls;
    int _debugDrawOrder = 0;
    float _currentFPS = 60.0f;
    int64_t _lastLayoutTimeUs = 0;
    int64_t _lastRenderTimeUs = 0;

    // Render stats (accumulated during frame, finalized in EndFrame)
    RenderStats _currentStats;
    RenderStats _lastStats;  // Stats from the last completed frame

    // Triple-buffering semaphore for GPU pipelining
    void* _frameSemaphore = nullptr;  // dispatch_semaphore_t
    // The frame's own autorelease pool, BeginFrame to EndFrame (#1270).
    void* _framePool = nullptr;
    void PushFramePool();
    void PopFramePool();

    // Readback control — only blit to CPU-readable texture when explicitly requested
    bool _needsReadback = false;

    // Buffer pool for reusing vertex/index Metal buffers across frames
    std::unique_ptr<MetalBufferPool> _bufferPool;
    // Every compute pipeline, with its reflected buffer arguments (#934).
    std::unique_ptr<MetalKernels> _kernels;
    // The mesh view pass's pipelines (MetalRenderer+Mesh.mm), made on the
    // first RenderMeshView.
    static void DestroyMeshPipelines(struct MetalMeshPipelines* p);
    std::unique_ptr<struct MetalMeshPipelines, void (*)(struct MetalMeshPipelines*)> _meshPipelines{nullptr, &MetalRenderer::DestroyMeshPipelines};
    // The drawable's size in device pixels, set by Resize and never swapped by
    // a compositing layer: a mesh pass with more pixels is no view on screen,
    // and its targets go a second after it (#1279).
    int _drawableWidth = 800, _drawableHeight = 600;

    // Async readback (#766): live tickets + the staging-buffer pool. Defined
    // in MetalRenderer.mm.
    struct ReadbackStore;
    std::unique_ptr<ReadbackStore> _readbackStore;
    // Histogram passes in flight (#1308), by ticket. Defined in
    // MetalRenderer+Histogram.mm; a shared_ptr, so no complete type here.
    struct HistogramJob;
    struct HistogramStore;
    std::shared_ptr<HistogramStore> _histogramStore;
    // ComputeHistogram's pass in a fresh command buffer, committed.
    bool CommitHistogramPass(void* texture, int width, int height, int channel, HistogramJob& out);

public:
    MetalRenderer(void* device, void* metalView);
    ~MetalRenderer() override;

    // Debug visualization
    void SetDebugMode(DebugMode mode) override { _debugMode = mode; }
    DebugMode GetDebugMode() const override { return _debugMode; }
    void ToggleDebugMode() override;
    void SetFPS(float fps) override { _currentFPS = fps; }
    void SetFrameTiming(int64_t layoutUs, int64_t renderUs) override {
        _lastLayoutTimeUs = layoutUs;
        _lastRenderTimeUs = renderUs;
    }
    RenderStats GetRenderStats() const override { return _lastStats; }

    bool BeginFrame() override;
    void EndFrame() override;
    void Resize(int width, int height) override;

    void BeginComputeBatch() override;
    void CommitComputeBatch() override;

    void FillRect(const Rect& rect, const Color& color) override;
    void FillRoundedRect(const Rect& rect, float radius, const Color& color) override;
    void FillRoundedRect(const Rect& rect, const CornerRadii& radii, const Color& color) override;
    void StrokeRect(const Rect& rect, float strokeWidth, const Color& color) override;
    void StrokeRoundedRect(const Rect& rect, float radius, float strokeWidth, const Color& color) override;
    void StrokeRoundedRect(const Rect& rect, const CornerRadii& radii, float strokeWidth, const Color& color) override;

    void FillRoundedRectShadow(const Rect& rect, float radius, const BoxShadow& shadow) override;
    void FillRoundedRectGlow(const Rect& rect, float radius, const Glow& glow) override;

    void FillRoundedRectLinearGradient(const Rect& rect, float radius, const LinearGradient& gradient) override;
    void FillRoundedRectRadialGradient(const Rect& rect, float radius, const RadialGradient& gradient) override;
    void FillRoundedRectLinearGradient(const Rect& rect, const CornerRadii& radii, const LinearGradient& gradient) override;
    void FillRoundedRectRadialGradient(const Rect& rect, const CornerRadii& radii, const RadialGradient& gradient) override;
    void FillCheckerRect(const Rect& rect, float cellWidth, float cellHeight,
                         const Color& light, const Color& dark) override;

    void PushClip(const Rect& rect) override;
    void PopClip() override;

    void PushRoundedClip(const Rect& rect, float cornerRadius) override;
    void PopRoundedClip() override;

    void PushTransform(const Transform2D& transform, const Rect& elementRect) override;
    void PopTransform() override;
    bool IsRectOutsideDrawArea(const Rect& localRect) const override;

    void PushOpacity(float opacity) override;
    void PopOpacity() override;
    float GetCurrentOpacity() const override;

    // Compositing layer (group opacity, blur, backdrop blur, layer mask)
    void PushCompositingLayer(const CompositingLayerSpec& spec) override;
    void PopCompositingLayer() override;
    void InvalidateFrozenBackdrop(const void* cacheKey) override;
    size_t GetFrozenBackdropCacheSize() const override { return _frozenBackdropCache.size(); }
    // Between frames `_width` / `_height` are the drawable's (a compositing
    // layer swaps them only while it is pushed).
    Size GetFramebufferSize() const override { return Size(static_cast<float>(_width), static_cast<float>(_height)); }

    void DrawTexturedQuad(const Rect& rect, void* texture, const Color& tint = Color::White(), bool luminanceAsAlpha = false, TextureFilter filter = TextureFilter::Default) override;

    void* LoadImageFromFile(const std::string& path) override;
    void* LoadImageFromData(const uint8_t* data, size_t length) override;
    void ReleaseTexture(void* texture) override;
    Size GetTextureSize(void* texture) override;

    // Async image loading support
    DecodedImage DecodeImageFromFile(const std::string& path) override;
    bool DecodeStoredImage(const std::string& path, int maxSide, StoredImage& out) override;   // MetalRenderer+StoredImage.mm
    DecodedImage DecodeImageFromData(const uint8_t* data, size_t length) override;
    bool ProbeImageSize(const std::string& path, int& width, int& height) override;
    std::vector<AnimatedImageFrame> DecodeAnimatedImageFrames(const uint8_t* data, size_t length, int maxFrames) override;
    void* UploadTexture(const DecodedImage& image) override;

    // Procedural texture generation (GPU compute)
    void* GenerateNoiseTexture(int width, int height, int noiseType,
                               float scale, float scaleY, int seed, int octaves, float persistence,
                               float offsetX = 0.0f, float offsetY = 0.0f,
                               int voronoiMode = 0,
                               float lacunarity = 2.0f, float warp = 0.0f,
                               int fractal = 0, bool tile = false,
                               bool float32 = false) override;
    void* GenerateGradientTexture(int width, int height, int gradientType,
                                  float angle, float centerX, float centerY,
                                  const float* stops, int stopCount,
                                  const GradientGeometry* geometry,
                                  bool float32 = false) override;
    void* GenerateCheckerboardTexture(int width, int height, int cellSize,
                                      const Color& lightColor, const Color& darkColor) override;
    void* BlendTextures(void* baseTexture, void* topTexture, int blendMode, float opacity) override;
    void* BlendTexturesMasked(void* baseTexture, void* topTexture, void* maskTexture,
                               int blendMode, float opacity, int maskMode = 0) override;
    bool BlendTexturesMaskedRegion(void* destTexture, void* topTexture, void* maskTexture,
                                   int blendMode, float opacity, int maskMode,
                                   int regionX, int regionY) override;
    void BlendTexturesRegion(void* destTexture, void* baseTexture, void* topTexture,
                              int blendMode, float opacity,
                              int regionX, int regionY, int regionW, int regionH) override;
    void* CompositeLayers(const LayerCompositeInput* layers, int layerCount,
                          int width, int height,
                          void* destTexture,
                          const CompositeRegion* region) override;

private:
    // One-batch dispatch helper for CompositeLayers. Caller must have
    // already validated layerCount <= kMaxLayersPerCompositeBatch (16)
    // and ensured all textures are non-null. The public CompositeLayers
    // handles validation, the 16-layer cap, and chunked dispatch for
    // larger stacks.
    //
    // `region` (nullable) — #215. When non-null, the kernel
    // dispatches only over the region's pixels (and the rest of
    // destTexture stays untouched). Chunked dispatch passes the region
    // through to every batch unchanged (each batch covers the same
    // region; only the layer slots vary).
    void* dispatchCompositeOneBatch(const LayerCompositeInput* layers, int layerCount,
                                    int width, int height,
                                    void* destTexture,
                                    const CompositeRegion* region);
public:
    void BlitTexture(void* destTexture, void* srcTexture,
                      int dstX, int dstY, int srcX, int srcY,
                      int w, int h,
                      int blendMode, float opacity) override;
    void BlitTextureRects(void* destTexture, void* srcTexture,
                          const BlitRect* rects, int count,
                          int blendMode, float opacity) override;
    void BlitTextureMasked(void* destTexture, void* srcTexture, void* maskTexture,
                            int dstX, int dstY, int srcX, int srcY,
                            int w, int h,
                            int blendMode, float opacity) override;
    void BlitTextureAffine(void* destTexture, void* srcTexture,
                            int dstX, int dstY, int dstW, int dstH,
                            float scaleX, float scaleY, float rotation,
                            int blendMode, float opacity) override;
    bool BlitTextureAffineClipped(void* destTexture, void* srcTexture, void* clipTexture,
                                  int dstX, int dstY, int dstW, int dstH,
                                  float scaleX, float scaleY, float rotation,
                                  int blendMode, float opacity) override;
    void DrawCanvas2D(void* targetTexture, int width, int height, float pixelRatio,
                       const double* ops, size_t opCount,
                       void* const* srcTextures, size_t srcCount) override;
    void* CreateTextureFromAlphaBytes(const uint8_t* alphaBytes, int width, int height) override;
    void* CreateTextureFromRGBABytes(const uint8_t* rgbaBytes, int width, int height) override;
    void* CreateTextureFromRGBAFloats(const float* rgba, int width, int height) override;
    /** The parent target's pixels under `screenBounds`, as a fresh texture
     *  (#642). Shared by backdrop blur and blended compositing layers. */
    /** Textured pipeline with blending OFF, for the one draw that must
     *  overwrite its region: a blended compositing layer's result (#642). */
    void* _texturedReplacePipelineState = nullptr;
    /** Set only around that draw; FlushTexturedBatch reads it. */
    bool _texturedReplace = false;

    void* CaptureBackdropRegion(void* parentMSAATexture, const Rect& screenBounds,
                                int pixelW, int pixelH);

    void* RenderVectorPathsToTexture(const std::vector<VectorRasterPath>& paths,
                                     int width, int height, float scale) override;
    // MetalRenderer+Mesh.mm: the mesh view pass (core/MeshView.h).
    void* RenderMeshView(const MeshDrawList& list, const MeshViewSpec& spec) override;
    void* RenderMeshViewReusing(const MeshDrawList& list, const MeshViewSpec& spec, void* reuse) override;
    void* CreateMeshSurface(const MeshDrawList& list) override;
    void ReleaseMeshSurface(void* surface) override;
    void* RenderMeshViewDraws(const MeshDrawList& overlay, const MeshSurfaceDraw* draws, size_t drawCount,
                              const MeshViewSpec& spec, void* reuse) override;
    // The kept targets of a pass larger than the window, freed a second after
    // the last such pass (MetalRenderer+Mesh.mm, #1279).
    std::optional<std::chrono::steady_clock::time_point> NextDeadline() const override;
    void ServiceDeadline() override;
    // The one pass behind the three above (MetalRenderer+Mesh.mm).
    void* RenderMeshPass(const MeshDrawList& list, const MeshSurfaceDraw* draws, size_t drawCount,
                         const MeshViewSpec& spec, void* reuse);

    // Filter operations (GPU compute)
    void* ApplyBlur(void* texture, float radius, int quality, bool wrap) override;
    void* ApplyBlurReduced(void* input, const BlurPlan& plan, bool wrap);  // ApplyBlur past sigma 12
    void* ApplySharpen(void* texture, float amount, float radius, bool wrap) override;
    void* ApplyColorAdjust(void* texture, float brightness, float contrast,
                           float saturation, float hue) override;
    void* ApplyTransform(void* texture, float translateX, float translateY,
                         float scale, float rotation, bool flipX, bool flipY) override;
    void* ApplyLevels(void* texture, float inputBlack, float inputWhite,
                      float gamma, float outputBlack, float outputWhite) override;
    void* ApplyMask(void* texture, void* mask, bool invert) override;
    void* ApplyComposite(void* baseTexture, void* overlayTexture) override;
    void* ApplyInvert(void* texture, int channels) override;
    void* ApplyThreshold(void* texture, float threshold, float smoothness) override;
    void* ApplyCrop(void* texture, float left, float top, float right, float bottom,
                    int& outWidth, int& outHeight) override;
    void* CropExtendTexture(void* texture, int newWidth, int newHeight,
                             int offsetX, int offsetY,
                             int& outWidth, int& outHeight) override;
    bool ApplyChannelSplit(void* texture, void*& outR, void*& outG, void*& outB, void*& outA) override;
    void* ApplyChannelMerge(void* texR, void* texG, void* texB, void* texA,
                            int width, int height) override;
    void* ApplyTile(void* texture, int repeatX, int repeatY,
                    float offsetX, float offsetY, bool mirror) override;
    void* ApplyGradientMap(void* texture, const float* stops, int stopCount, const float* stopAlphas) override;
    void* ApplyFloodFillRandomGrayscale(void* texture, float bias, float range, uint32_t seed) override;
    bool  ApplyScatter(void* stampTexture, int outWidth, int outHeight,
                       const float* instanceData, int instanceCount,
                       const Color& bgColor, int blendMode,
                       bool wrap, void* maskTexture,
                       const ScatterAngleMap& angle,
                       const ScatterAtlas& atlas,
                       const ScatterPlace& place,
                       void** imageOut, void** idOut) override;
    bool  ApplyParticles(int outWidth, int outHeight,
                         const float* particleData, int particleCount,
                         int shapeType, const Color& color, const Color& bgColor,
                         int blendMode,
                         void** imageOut, void** idOut) override;
    void* ApplyHSLAdjust(void* texture, float hue, float saturation, float lightness,
                         float targetHue, float targetRange, float targetFalloff) override;
    void* ApplyWarp(void* sourceTexture, void* displacementTexture, float strength, bool wrap) override;
    bool GenerateSDFShapeTexture(int width, int height, int shapeType,
                                  float size, float edgeBand, float rotation,
                                  float offsetX, float offsetY,
                                  float paramA, float paramB, float paramC, float paramD,
                                  const Color& fillColor, const Color& edgeColor, const Color& bgColor,
                                  void** sdfOut, void** imageOut,
                                  bool float32 = false, bool stretch = false) override;

    // Brush painting operations (GPU compute)
    void* CreateBlankTexture(int width, int height, float r, float g, float b, float a) override;
    void* CreateBlankTextureF16(int width, int height, float r, float g, float b, float a) override;
    void BrushStamp(void* texture, float x, float y, float radius, float hardness,
                    float r, float g, float b, float a, float opacity, int blendMode,
                    int renderingMode,
                    void* grainTex = nullptr, int grainW = 0, int grainH = 0,
                    float grainDepth = 0.0f, float grainScale = 1.0f,
                    int grainMode = 0, float grade = 0.0f,
                    void* maskTex = nullptr,
                    float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                    float buildup = 0.0f, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f,
                    int aliasedShape = 0, float grainMovement = 0.0f) override;
    void BrushStampTextured(void* texture, void* shapeTex, float x, float y, float radius,
                            float hardness, float r, float g, float b, float a,
                            float opacity, int blendMode, float rotation,
                            int renderingMode,
                            void* grainTex = nullptr, int grainW = 0, int grainH = 0,
                            float grainDepth = 0.0f, float grainScale = 1.0f,
                            int grainMode = 0, float grade = 0.0f,
                            void* maskTex = nullptr,
                            float roundness = 1.0f, bool flipX = false, bool flipY = false,
                            float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                            float buildup = 0.0f, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f, float grainMovement = 0.0f) override;
    void BrushStampBatch(void* texture, int count,
                          const float* xs, const float* ys,
                          const float* sizes, const float* opacities,
                          float hardness,
                          float r, float g, float b, float a,
                          int blendMode, int renderingMode,
                          void* grainTex = nullptr,
                          float grainDepth = 0.0f, float grainScale = 1.0f,
                          int grainMode = 0, float grade = 0.0f,
                          void* maskTex = nullptr,
                          float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                          const float* buildups = nullptr, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f,
                          int aliasedShape = 0, float grainMovement = 0.0f) override;
    const StoreRoundingProbe& GetStoreRoundingProbe() const override { return _storeProbe; }
    void SetForceFusedRoundFenceForTests(bool on) override { _forceFusedRoundFence = on; }
    uint32_t ComputeWriteRefusalsForTests() const override { return 0; }
    double GPUBytesAllocatedForTests() const override;   // MetalRenderer+Memory.mm
    double DrawableBytesForTests() const override;       // MetalRenderer+Memory.mm
    int HoldDrawablesForTests(int count) override;       // MetalRenderer+Memory.mm
    double MeshTargetBytesForTests() const override;     // MetalRenderer+Mesh.mm
    bool ReadFloatImageForTests(const std::string& path, int& width, int& height, std::vector<float>& rgba) override;   // MetalRenderer+Export.mm
    void BrushStampTexturedBatch(void* texture, void* shapeTex, int count,
                                  const float* xs, const float* ys,
                                  const float* sizes, const float* opacities,
                                  const float* rotations,
                                  float hardness,
                                  float r, float g, float b, float a,
                                  int blendMode, int renderingMode,
                                  void* grainTex = nullptr,
                                  float grainDepth = 0.0f, float grainScale = 1.0f,
                                  int grainMode = 0, float grade = 0.0f,
                                  void* maskTex = nullptr,
                                  float roundness = 1.0f, bool flipX = false, bool flipY = false,
                                  float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                                  const float* buildups = nullptr, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f,
                                  const float* roundnesses = nullptr, float grainMovement = 0.0f) override;
    void BrushSmudge(void* texture, float curX, float curY,
                     float prevX, float prevY,
                     float radius, float hardness,
                     float strength, float opacity,
                     void* maskTex = nullptr) override;
    void BrushStampWet(void* wetBase, void* depositTex, void* pickupTex,
                       void* pickupRef,
                       void* wetSnap, void* depSnap, void* pickupSnap,
                       void* shapeTex, void* grainTex, int grainW, int grainH,
                       void* maskTex, const WetStampParams& p) override;
    void BrushClone(void* texture, void* sourceTex,
                    float curX, float curY,
                    float offX, float offY,
                    float radius, float hardness,
                    float opacity,
                    void* maskTex = nullptr) override;
    void BrushHeal(void* texture, void* sourceTex, void* blurredTex,
                   float curX, float curY,
                   float offX, float offY,
                   float radius, float hardness,
                   float opacity,
                   void* maskTex = nullptr) override;
    void PoissonHeal(void* texture, void* snapshotTex,
                     float offX, float offY,
                     int x0, int y0, int x1, int y1, int iterations) override;
    void ApplyWetEdges(void* texture, float strength) override;
    void ApplyWetEdgesRegion(void* src, void* dst, int x, int y, int w, int h,
                             float strength) override;
    void ApplyBurntEdges(void* texture, float strength, int blendMode) override;
    void* BlurTexture(void* texture, float sigma) override;
    void* CopyTexture(void* texture) override;
    void* BuildMipChain(void* level0, const std::vector<void*>& authoredLevels) override;
    void ClearTexture(void* texture, float r, float g, float b, float a) override;
    void* RotateTexture90(void* texture, bool clockwise) override;
    void* ResizeTexture(void* texture, int newWidth, int newHeight) override;
    bool ComputeKeyStats(void* keyMapTexture, int width, int height,
                         std::vector<KeyStatsEntry>& outStats) override;
    void* ComputeHistogramRange(void* texture, int mode) override;
    void* ComputeHistogramMatch(void* texture, void* reference, int mode, float low, float mid, float high) override;
    void* LabelComponents(void* texture, float threshold, int connectivity) override;
    void* ApplyKeyRegions(void* keyMap, int mode, uint32_t gradientSeed, void** verdictOut) override;
    bool ComputeHistogram(void* texture, int width, int height, int channel,
                          std::vector<uint32_t>& outBins) override;
    uint64_t BeginHistogram(void* texture, int width, int height, int channel) override;
    ReadbackState PollHistogram(uint64_t ticket, std::vector<uint32_t>& outBins) override;
    void CancelHistogram(uint64_t ticket) override;
    bool ResizeAndReadTexture(void* texture, int newWidth, int newHeight,
                               uint8_t* pixelData) override;

    ShaderResult CompileAndRunShader(const std::string& source,
                                      void* inputTexture,
                                      int width, int height,
                                      float paramX, float paramY,
                                      float paramZ, float paramW,
                                      const std::vector<void*>& additionalTextures = {},
                                      const std::vector<float>& userUniforms = {},
                                      ShaderOutputFormat outputFormat = ShaderOutputFormat::RGBA8) override;
    ShaderOutputFormat GetTextureFormat(void* texture) override;

    void DrawTriangles(const float* vertices, size_t vertexCount,
                       const uint32_t* indices, size_t indexCount,
                       const Color& color, float offsetX = 0, float offsetY = 0) override;

    void DrawTrianglesWithAlpha(const float* vertices, const float* alphas, size_t vertexCount,
                                const uint32_t* indices, size_t indexCount,
                                const Color& color, float offsetX = 0, float offsetY = 0) override;

    bool CaptureScreenshot(const std::string& path) override;
    bool ReadPixel(int x, int y, uint8_t* rgba) override;
    bool ReadDevicePixel(int px, int py, uint8_t* rgba) override;
    bool ReadTextureData(void* texture, int width, int height, uint8_t* pixelData) override;
    bool ReadTextureDataFloat(void* texture, int width, int height, float* out) override;
    uint64_t BeginReadback(void* texture, int width, int height) override;
    ReadbackState PollReadback(uint64_t ticket, ReadbackView& out) override;
    ReadbackState WaitReadback(uint64_t ticket, ReadbackView& out) override;
    void CancelReadback(uint64_t ticket) override;
    bool ExportTextureToFile(void* texture, int width, int height,
                             const std::string& path, const std::string& format,
                             int quality, bool straight) override;

    bool CaptureRetainedLayer(uint64_t key, const Rect& rect) override;
    bool DrawRetainedLayer(uint64_t key, const Rect& rect) override;
    void ReleaseRetainedLayer(uint64_t key) override;
    size_t GetRetainedLayerBytes() const override;

    void RequestReadback() override { _needsReadback = true; }
    void SetExactRendering(bool on) override;
    int FrameSampleCount() const override { return _actualSampleCount; }
    bool ReadbackFrame(std::vector<uint8_t>& bgra, int& width, int& height) override;
    bool CaptureNextFrame(void* pixelBuffer, FrameCaptureDone done) override;
    bool DropFrameCapture() override;
    bool ReadNextFrame(int x, int y, int width, int height, FrameReadDone done) override;
    void DropFrameRead() override;

    void* GetDevice() const { return _device; }
    void* GetCommandQueue() const { return _commandQueue; }
    void SetScale(float scale) { _scale = scale; }
    float GetScale() const { return _scale; }
    float GetDevicePixelRatio() const override { return _scale; }
    // Device pixels a point drawn now covers, under the current transform.
    float PixelsPerPoint() const {
        const float* m = _currentTransform.m;
        return std::sqrt(std::fabs(m[0] * m[4] - m[1] * m[3])) * _scale;
    }

    // Internal methods for adding geometry
    void AddVertex(float x, float y, const Color& color);
    void AddTriangle(uint32_t i0, uint32_t i1, uint32_t i2);
    void AddQuad(const Rect& rect, const Color& color);
    void AddRoundedRect(const Rect& rect, float radius, const Color& color);
    void AddArc(float cx, float cy, float radius, float startAngle, float endAngle, const Color& color, int segments = 8);

    // SDF rendering for anti-aliased shapes
    void AddSDFRoundedRect(const Rect& rect, float radius, float borderWidth, const Color& color);
    void AddSDFRoundedRect(const Rect& rect, const CornerRadii& radii, float borderWidth, const Color& color);
    void FlushSDFBatch();
    void FlushGradientBatch();
    void FlushTexturedBatch();
    void AddTexturedQuadUV(const Rect& screenRect, float u0, float v0, float u1, float v1,
                           void* texture, const Color& tint, bool luminanceAsAlpha,
                           TextureFilter filter = TextureFilter::Default);
    // DrawTexturedQuad over part of the texture: (u0, v0)-(u1, v1) onto rect.
    void DrawTexturedQuadUV(const Rect& rect, float u0, float v0, float u1, float v1, void* texture,
                            const Color& tint = Color::White(), bool luminanceAsAlpha = false,
                            TextureFilter filter = TextureFilter::Default);

    void FlushBatch();

    Point ApplyCurrentTransform(const Point& p) const;
    Rect ApplyCurrentTransform(const Rect& rect) const;

private:
    void UpdateMSAATexture(int width, int height);
    // A headless renderer's frame target at the logical size times the scale,
    // made again when either changes. Not retained by the caller.
    void* AcquireOffscreenTarget();
    void ReleaseOffscreenTarget();
    // The capture CaptureNextFrame armed: `target` blitted into its pixel
    // buffer in `commandBuffer`, done when that completes. Called by EndFrame.
    void EncodeFrameCapture(void* commandBuffer, void* target);
    void* _captureBuffer = nullptr;     // CVPixelBufferRef, retained while armed
    FrameCaptureDone _captureDone;
    // The read ReadNextFrame armed: the rect of `target` blitted into a buffer
    // of its own in `commandBuffer`. Called by EndFrame.
    void EncodeFrameRead(void* commandBuffer, void* target);
    struct { int x = 0, y = 0, width = 0, height = 0; } _frameReadRect;
    FrameReadDone _frameReadDone;
    void* _captureTextureCache = nullptr;  // CVMetalTextureCacheRef, made at the first capture
    // Records a pipeline's descriptor for SetExactRendering (see _sampleCountedPipelines).
    void TrackSampleCountedPipeline(void* descriptor, void** slot);
    // Resolve a render target into a single-sample texture: an MSAA resolve,
    // or a copy while rendering single-sample. clear: the target was never
    // drawn this frame, so it resolves the clear colour.
    void EncodeResolve(void* commandBuffer, void* target, void* destination, bool clear);
    // The open render encoder on the current target, opened (clearing or
    // loading it) if the open one draws elsewhere. Callers draw; they never
    // end it.
    void* AcquireRenderEncoder();
    TargetPasses& PassesOf(void* target);
    // End the open render encoder, storing its target. Every other encoder on
    // the frame's command buffer starts with this.
    void EndRenderEncoder();
    void UpdateStencilTexture(int width, int height);
    void CreateStencilPipeline();
    void CreateDepthStencilStates();
    void CompileComputePipelines();
    // Compositing texture pool
    CompositingTextureSet* AcquireCompositingTextures(int pixelW, int pixelH);
    void ReleaseCompositingTextures(CompositingTextureSet* set);
    void PurgeCompositingPool();
    // Retained layers: the device rect a picture of `rect` covers, false
    // where a copy would not land on the same pixels. Purge: release the
    // pictures no frame drew lately, or all.
    bool RetainedDeviceRect(const Rect& rect, int& x0, int& y0, int& x1, int& y1) const;
    void PurgeRetainedLayers(bool all);
    // Frees the mesh pass's kept targets no pass drew into lately, and a
    // large pass's once its second is up (#1279).
    void TrimMeshTargets();
    bool IsInCompositingLayer() const { return !_compositingStack.empty(); }
    // Inline separable Gaussian blur (operates on compositing resolve texture)
    void ApplySeparableBlur(void* texture, int texWidth, int texHeight,
                            float sigma, int kernelRadius);
    // Debug visualization
    void RecordDebugDraw(const Rect& bounds, BatchType batchType);
    void RenderDebugOverlay();
    Color GetBatchTypeColor(BatchType type) const;
};

} // namespace magerie
