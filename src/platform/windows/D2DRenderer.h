#pragma once

#include "renderer/IRenderer.h"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <dxgi1_3.h>  // IDXGISwapChain2 + FRAME_LATENCY_WAITABLE_OBJECT
#include <d2d1_1.h>
#include <d2d1_1helper.h>
#include <dwrite.h>  // Canvas2D text (DrawCanvas2D FILL_TEXT)
#include <wrl/client.h>
#include <atomic>
#include <chrono>
#include <functional>
#include <initializer_list>
#include <memory>
#include <mutex>
#include <span>
#include <stack>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace magerie {

// Batch type for debug visualization. Mirrors MetalRenderer.h's enum so the
// Cmd/Ctrl+Shift+D bounds overlay colour-codes draw calls the same way on
// both platforms (D2D has no real vertex batches — the type is purely a
// colour key here).
enum class BatchType {
    Regular,   // Fills / strokes with no border radius
    SDF,       // Rounded rects (D2D rounded-rect primitives)
    Gradient,  // Gradient fills
    Textured   // Text or images
};

// Debug info recorded per draw call when a debug mode is active. The
// transform is the logical (pre-DPI) user-space matrix at draw time;
// RenderDebugOverlay re-applies it (× DPI) so outlines track rotated /
// scaled elements. Windows stores D2D1_MATRIX_3X2_F where Mac stores Mat3.
struct DebugDrawInfo {
    Rect bounds;
    D2D1_MATRIX_3X2_F transform;
    BatchType batchType;
    int drawOrder;
};

// The D3D11 immediate context, reachable only with D2D's cross-thread lock
// held: raw D3D11 must serialize against D2D's device-context-state swaps,
// and pipeline executors run on workers (#417). Re-entrant.
class D3DImmediateContext {
public:
    class Locked {
    public:
        ~Locked() { if (_mt) _mt->Leave(); }
        Locked(const Locked&) = delete;
        Locked& operator=(const Locked&) = delete;
        ID3D11DeviceContext* operator->() const { return _ctx; }
        ID3D11DeviceContext* get() const { return _ctx; }
        explicit operator bool() const { return _ctx != nullptr; }
    private:
        friend class D3DImmediateContext;
        Locked(ID3D11DeviceContext* ctx, ID2D1Multithread* mt) : _ctx(ctx), _mt(mt) { if (_mt) _mt->Enter(); }
        ID3D11DeviceContext* _ctx;
        ID2D1Multithread* _mt;
    };
    Locked Lock() const { return Locked(_ctx.Get(), _mt.Get()); }
    explicit operator bool() const { return _ctx != nullptr; }
    void SetLock(ComPtr<ID2D1Multithread> mt) { _mt = std::move(mt); }
    // The lock itself, for an object that takes it later on another thread
    // (a mapped readback's unmap, #1141).
    ComPtr<ID2D1Multithread> LockObject() const { return _mt; }
    void Reset(ComPtr<ID3D11DeviceContext> ctx = nullptr) { _ctx = std::move(ctx); }
private:
    ComPtr<ID3D11DeviceContext> _ctx;
    ComPtr<ID2D1Multithread> _mt;
};

// The mesh view pass's device objects (D2DRenderer+Mesh.cpp).
struct D3DMeshViewPipelines;

class D2DRenderer : public IRenderer {
    // D3D11
    ComPtr<ID3D11Device> _d3dDevice;
    D3DImmediateContext _d3dContext;
    ComPtr<IDXGIDevice> _dxgiDevice;
    ComPtr<IDXGISwapChain1> _swapChain;
    ComPtr<IDXGISurface> _heldBackBufferForTests;   // HoldBackBufferForTests (#983)
    // Waitable frame-latency handle (DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT).
    // Signaled when DXGI is ready to accept a new frame; the main loop waits
    // on this between renders so it doesn't have to block inside Present().
    // Lifetime: owned by us (CloseHandle in ReleaseDeviceResources).
    HANDLE _frameLatencyWaitable = nullptr;

    // Direct2D
    ComPtr<ID2D1Factory1> _d2dFactory;
    ComPtr<ID2D1Device> _d2dDevice;
    ComPtr<ID2D1DeviceContext> _d2dContext;
    ComPtr<ID2D1Bitmap1> _targetBitmap;
    // Side-buffer mirror of the back buffer for readback. The swap chain uses
    // DXGI_SWAP_EFFECT_FLIP_DISCARD (best perf), which means _targetBitmap is
    // discarded after Present() — ReadPixel / ReadTextureData / screenshot
    // would read garbage. When _readbackRequested is set, EndFrame() copies
    // _targetBitmap → _readbackBitmap BEFORE Present, and the readback paths
    // sample from _readbackBitmap instead.
    ComPtr<ID2D1Bitmap1> _readbackBitmap;
    bool _readbackRequested = false;
    ComPtr<ID2D1SolidColorBrush> _brush;
    // DrawTexturedQuad's tint / luminanceAsAlpha (#986): one ColorMatrix,
    // created on first use, dropped with the device.
    ComPtr<ID2D1Effect> _imageTintEffect;
    // FillCheckerRect's tile (#1274): a 2x2 light/dark bitmap brush, wrapped
    // and sampled nearest, for the last colour pair; dropped with the device.
    ComPtr<ID2D1BitmapBrush> _checkerBrush;
    Color _checkerLight;
    Color _checkerDark;
    // Lazily created on first Canvas2D fillText (DrawCanvas2D); independent of
    // the UI text engine (DirectWriteEngine).
    ComPtr<IDWriteFactory> _canvas2dDWrite;

    // Window
    HWND _hwnd = nullptr;
    int _width = 800;
    int _height = 600;
    float _dpiScale = 1.0f;
    // A headless host's frame target (InitializeOffscreen): no HWND, no swap
    // chain. A D3D11 texture the renderer owns, wrapped as a drawable D2D
    // target bitmap through its DXGI surface (the swap chain's back buffer is
    // CANNOT_DRAW; this one is not). Frames end at EndDraw: nothing presents.
    bool _offscreen = false;
    // InitializeOffscreen's cpuDevice: D3D_DRIVER_TYPE_WARP for every device
    // this renderer makes, the first and any after a device loss.
    bool _cpuDevice = false;
    ComPtr<ID3D11Texture2D> _offscreenTexture;

    // State
    std::stack<D2D1_MATRIX_3X2_F> _transformStack;
    std::stack<float> _opacityStack;
    std::stack<ComPtr<ID2D1Layer>> _layerStack;  // For rounded clipping + compositing layers
    std::stack<bool> _compositingFallback;       // Per PushCompositingLayer: true if layer alloc failed and we baked opacity
    // Per compositing layer taken through PushLayer: true when it renders to
    // D2D's intermediate surface (opacity < 1 or a mask brush), which PopLayer
    // composites back, so the pop counts as a textured draw.
    std::stack<bool> _layerComposites;
    D2D1_MATRIX_3X2_F _currentTransform;
    // Device-pixel bounds of each PushClip, intersected with its parent: D2D
    // keeps no queryable copy of an axis-aligned clip. Read only by
    // IsRectOutsideDrawArea; balanced by PopClip, reset at BeginFrame.
    std::vector<D2D1_RECT_F> _clipRectsPx;
    float _currentOpacity = 1.0f;
    bool _inFrame = false;
    // Interleaving rule 1 at an IRenderer entry point: D2D's batched draws
    // reach the immediate context before a D3D11 op reads what they drew.
    // Only inside the frame's BeginDraw: between frames every draw opens and
    // closes its own BeginDraw, so nothing is batched, and a device-context
    // Flush there takes a reference on the current target (the back buffer)
    // that only the next EndDraw drops. With no frame drawn before the next
    // resize, ResizeBuffers is refused and the old buffer stays (#1074).
    void FlushFrameDraws() { if (_inFrame && _d2dContext) _d2dContext->Flush(); }
    DebugMode _debugMode = DebugMode::None;
    // Per-frame draw-call record for the bounds overlay (ShowBounds /
    // ShowDrawOrder). Cleared in BeginFrame, populated by RecordDebugDraw,
    // consumed by RenderDebugOverlay in EndFrame. Empty + untouched when
    // _debugMode == None.
    std::vector<DebugDrawInfo> _debugDrawCalls;
    int _debugDrawOrder = 0;
    // Record one draw call's bounds for the debug overlay. No-op unless a
    // debug mode is active. Called from the rect-based primitives.
    void RecordDebugDraw(const Rect& bounds, BatchType batchType);
    // Draw the debug overlay (element bounds + FPS counter) at EndFrame.
    // Mirrors MetalRenderer::RenderDebugOverlay.
    void RenderDebugOverlay();

    // Frame stats — accumulated during BeginFrame/EndFrame, snapshotted to
    // _lastStats at EndFrame so JS-side captureFrame() sees a stable view.
    RenderStats _currentStats;
    RenderStats _lastStats;
    float _currentFPS = 0.0f;
    int64_t _lastLayoutTimeUs = 0;
    // Per-frame perf instrumentation (set in EndFrame).
public:
    int64_t _lastEndDrawUs = 0;   // D2D EndDraw — flush commands to GPU
    int64_t _lastPresentUs = 0;   // DXGI Present — vsync + queue wait

private:
    uint64_t _presentCount = 0;   // see GetPresentCount
    // MAGERIE_PRESENT_STATS=1: each Present's result and the gap since the
    // last one, printed at shutdown (the hidden-test-window A/B).
    struct PresentStats {
        uint64_t ok = 0, occluded = 0, other = 0;
        std::vector<uint32_t> gapsUs;
        std::chrono::high_resolution_clock::time_point last{};
    };
    PresentStats _presentStats;
    std::function<void(unsigned, IDXGISwapChain*)> _presentObserverForTests;
    void NotePresent(HRESULT hr);
    void PrintPresentStats();
    bool _frameSlotHeld = false;  // see FrameSlotHeld
    FrameSlotStats _frameSlotStats;
    // ---------------------------------------------------------------------
    // D3D11 direct-rendering path for tessellated meshes with per-vertex
    // alpha. Bypasses D2D's `FillMesh` (which is aliased-only) by
    // rendering through a tiny HLSL vertex+pixel shader pair that mirrors
    // the macOS Metal pipeline (shaders/metal/Primitives.metal). The
    // tessellator emits a thin "fringe" of alpha=0 vertices around the
    // silhouette and the rasterizer interpolates per-vertex alpha across
    // the edge triangles — which alone is only marginal AA at 1× DPI.
    //
    // The batch is drawn single-sample into an offscreen texture sized to
    // the back-buffer (via `_targetBitmap->GetPixelSize()`; `_targetBitmap`
    // is set once at swap-chain creation and never reassigned, so this is
    // the back-buffer's pixel size), then composited onto the current D2D
    // target via DrawBitmap, so clips, opacity layers and blend layers
    // apply to it like any other D2D draw. Mesh appends happen during the
    // element-tree Render() walk where D2D's current target IS the
    // back-buffer; the SetTarget swaps that happen for compute / texture
    // ops run outside Render(), so the sized-to-back-buffer assumption
    // holds. The edge AA is the tessellator's fringe (a 1-device-px alpha
    // ramp on fills and strokes).
    //
    // The texture is NOT multisampled, on purpose. This path used to draw
    // into an 8x MSAA target, and on an RTX 3080 that target was not
    // bit-stable: the same vertices, indices and state gave different raw
    // samples from one draw to the next (a few hundred edge pixels per
    // dense frame, some pixels' samples collapsed to their mean), at 8x
    // and 4x, in BGRA8, RGBA8 and RGBA16F, with sample-rate shading, with
    // the D3D11 debug layer silent. WARP and single-sample were exact. A
    // renderer that does not redraw the same scene to the same pixels
    // defeats the stale-frame check (#760). See docs/windows-notes.md
    // "Mesh AA: why single-sample".
    //
    // Safety: we Flush() the D2D context before the D3D11 Draw so D2D's
    // batched commands hit the texture in the correct order; the
    // intermediate DrawBitmap composite is a regular D2D call that
    // honours z-order with surrounding D2D draws. No SetTarget swaps
    // on the back-buffer target, no nested BeginDraw (both of which
    // corrupted state in the prior bitmap cache attempt, reverted
    // 2026-05-18). If the offscreen texture cannot be created on this
    // device, we fall back to the direct back-buffer RTV path (same
    // per-vertex alpha, but drawn under D2D's clips and layers); if THAT
    // fails we fall back to FillMesh aliased.
    ComPtr<ID3D11RenderTargetView> _meshBackBufferRTV;
    ComPtr<ID3D11VertexShader> _meshVS;
    ComPtr<ID3D11PixelShader>  _meshPS;
    ComPtr<ID3D11InputLayout>  _meshInputLayout;
    ComPtr<ID3D11Buffer>       _meshVertexBuffer;
    ComPtr<ID3D11Buffer>       _meshIndexBuffer;
    ComPtr<ID3D11Buffer>       _meshUniformBuffer;  // viewport size (b0)
    ComPtr<ID3D11BlendState>   _meshBlendState;
    ComPtr<ID3D11RasterizerState> _meshRasterizerState;
    UINT _meshVertexCapacity = 0;  // in vertex slots
    UINT _meshIndexCapacity  = 0;  // in indices

    // Offscreen single-sample target the batch draws into, and its D2D
    // wrap for the DrawBitmap composite. Sized to the back-buffer, grown
    // on demand, never shrunk. Allocated/refreshed lazily on the first
    // mesh draw of a frame after Resize / device init.
    ComPtr<ID3D11Texture2D>        _meshTexture;
    ComPtr<ID3D11RenderTargetView> _meshRTV;
    ComPtr<ID2D1Bitmap1>           _meshBitmap;
    UINT _meshTextureWidth  = 0;
    UINT _meshTextureHeight = 0;
    // Set when creating the offscreen target failed on this device, so
    // the flush goes straight to the direct-RTV fallback instead of
    // retrying every frame. Cleared with the device.
    bool _meshOffscreenFailed = false;

    // Deferred mesh batch. Mirrors MetalRenderer's pattern: callers append
    // pre-transformed (screen-space) vertices into these vectors and the
    // GPU work happens once per FlushMeshBatch(), not once per
    // DrawTrianglesWithAlpha call. Flush is wired into every back-buffer
    // draw primitive so submission order (z-order) is preserved when mesh
    // calls interleave with rects/text/textures. See D2DRenderer.cpp for
    // the flush wiring list. The win is mostly in tail latency / worst-
    // case-per-frame consistency — the typical UI interleaves mesh tightly
    // with D2D primitives so batches are small (2–10 prims), but the win
    // shows up clearly when a long run of mesh calls lands together (e.g.
    // many connection curves drawn in sequence).
    //
    // Per-batch AABB of the screen-space vertices, tracked at append time
    // and consumed at flush time. The DrawBitmap composite uses this so
    // the per-flush cost scales with batch geometry, not back-buffer
    // size — a flush carrying one 22-px icon composites ~24×24 fragments
    // instead of ~2M.
    struct MeshVertex {
        float x, y;
        float r, g, b, a;
    };
    std::vector<MeshVertex> _meshBatchVertices;
    std::vector<uint32_t>   _meshBatchIndices;
    float _meshBatchBboxMinX = 0;
    float _meshBatchBboxMinY = 0;
    float _meshBatchBboxMaxX = 0;
    float _meshBatchBboxMaxY = 0;
    void FlushMeshBatch();

    // Radii already clamped.
    void FillRoundedShape(const D2D1_RECT_F& r, const CornerRadii& radii, ID2D1Brush* brush);

    // One-time compile + state setup; returns false on any failure so the
    // caller can fall back to the FillMesh aliased path.
    bool EnsureMeshD3D11Pipeline();
    // Refresh the back-buffer RTV, needed after Resize() / RECREATE_TARGET.
    // Only used by the direct-RTV fallback path.
    bool EnsureMeshBackBufferRTV();
    // Ensure the offscreen texture + RTV + D2D bitmap sized to at least
    // (width, height) physical pixels. Returns false if creation fails;
    // the caller then falls back to the direct-RTV path.
    bool EnsureMeshOffscreenResources(UINT width, UINT height);
    // Grow the dynamic vertex/index buffers if `wantedVertices` /
    // `wantedIndices` exceeds the current capacity. Called from
    // FlushMeshBatch with the accumulated batch size.
    bool EnsureMeshBuffers(UINT wantedVertices, UINT wantedIndices);

    // The glow as a distance field (#601), MetalRenderer's SDF glow branch:
    // one quad per glow whose pixel shader evaluates the rounded box in local
    // units, drawn into the mesh path's offscreen texture and composited the
    // same way (its box cleared first, NEAREST DrawBitmap under identity), so
    // D2D's clips and layers still apply. Shares the mesh blend and rasterizer
    // states; its own shaders, layout, 4-vertex buffer and cbuffer.
    // D2DRenderer+Glow.cpp.
    struct GlowPipeline {
        ComPtr<ID3D11VertexShader> vs;
        ComPtr<ID3D11PixelShader>  ps;
        ComPtr<ID3D11InputLayout>  inputLayout;
        ComPtr<ID3D11Buffer>       vertexBuffer;
        ComPtr<ID3D11Buffer>       uniformBuffer;
    };
    GlowPipeline _glow;
    bool EnsureGlowPipeline();
    // False when the D3D11 path is unavailable: the caller then draws the
    // old ring stack.
    bool DrawGlowSDF(const Rect& rect, float radius, const Glow& glow);

    // The mesh view pass's shaders and states (D2DRenderer+Mesh.cpp), made on
    // the first RenderMeshView and dropped with the device. Metal's
    // _meshPipelines.
    static void DestroyMeshViewPipelines(D3DMeshViewPipelines* p);
    std::unique_ptr<D3DMeshViewPipelines, void (*)(D3DMeshViewPipelines*)> _meshViewPipelines{nullptr, &D2DRenderer::DestroyMeshViewPipelines};
    // False when a shader or state failed on this device (logged once).
    bool EnsureMeshViewPipelines();
    // The pass's 17 vertex and pixel stages compile off the main thread from
    // device creation: inline, D3DCompile took the first 3D preview hundreds
    // of ms on the main thread, under D2D's lock (the Torso's slow first draw).
    // The bytecode holds no device, so it outlives a lost one. Every stage, or
    // none when one failed; waits for the warm-up still running.
    void StartMeshViewShaderPrewarm();
    void StopMeshViewShaderPrewarm();
    std::vector<ComPtr<ID3DBlob>> MeshViewBytecode();
    std::mutex _meshViewPrewarmMutex;                    // the thread object; the bytecode once joined
    std::thread _meshViewPrewarmThread;
    std::atomic<bool> _meshViewPrewarmCancel{false};
    std::vector<ComPtr<ID3DBlob>> _meshViewBytecode;     // written by the warm-up, read after its join
public:

    // Per-primitive breakdown — accumulated across the frame, snapshotted
    // at EndFrame so consumers see the previous frame's totals. Use to
    // answer "the 29ms render time spent how much in which call?".
    struct PrimTimings {
        int64_t fillRectUs = 0;             int fillRectCalls = 0;
        int64_t fillRoundedRectUs = 0;      int fillRoundedRectCalls = 0;
        int64_t fillGradientUs = 0;         int fillGradientCalls = 0;
        int64_t strokeRectUs = 0;           int strokeRectCalls = 0;
        int64_t strokeRoundedRectUs = 0;    int strokeRoundedRectCalls = 0;
        int64_t drawTextUs = 0;             int drawTextCalls = 0;
        int64_t drawTexturedQuadUs = 0;     int drawTexturedQuadCalls = 0;
        int64_t drawTrianglesUs = 0;        int drawTrianglesCalls = 0;
        int64_t drawTriAlphaUs = 0;         int drawTriAlphaCalls = 0;
        int64_t pushLayerUs = 0;            int pushLayerCalls = 0;
        int64_t popLayerUs = 0;             int popLayerCalls = 0;
        int64_t pushClipUs = 0;             int pushClipCalls = 0;
        int64_t pushRoundedClipUs = 0;      int pushRoundedClipCalls = 0;
        void Reset() { *this = PrimTimings{}; }
    };
    PrimTimings _curPrim;
    PrimTimings _lastPrim;
private:
    int64_t _lastRenderTimeUs = 0;

    bool CreateDeviceResources();
    bool CreateFactoryAndDevice();
    bool CreateSwapChain();
    bool CreateOffscreenTarget();
    bool CreateRenderTarget();
    void ReleaseDeviceResources();

    // Helper to apply opacity to color
    D2D1_COLOR_F ApplyOpacity(const Color& color) const;

    // ---------------------------------------------------------------------
    // HLSL compute pipeline (#162)
    // ---------------------------------------------------------------------
    // Compute shaders compiled at first use, cached by source-string hash.
    // _computeConstantBuffer holds the per-dispatch params (16-aligned, up to
    // kComputeConstantBufferSize). Each compute kernel knows its own param layout.
    // These four: under _d3dContext.Lock() (main thread and pipeline workers).
    std::unordered_map<size_t, ComPtr<ID3D11ComputeShader>> _computeShaderCache;
    ComPtr<ID3D11Buffer> _computeConstantBuffer;
    // Per kernel: its reflected b0 size and entry, for DispatchCompute.
    struct ComputeKernelInfo { UINT b0Bytes = 0; std::string entry; bool reported = false; };
    std::unordered_map<ID3D11ComputeShader*, ComputeKernelInfo> _computeKernels;
    UINT _computeUploadBytes = 0;
    // The smudge dab's source rect, copied before its dispatch (#780): in the
    // canvas's format, reused across dabs, grown on demand. See
    // TryComputeBrushSmudge.
    ComPtr<ID3D11Texture2D> _smudgeSourceTex;
    ComPtr<ID3D11ShaderResourceView> _smudgeSourceSRV;
    // Async readback (#766): staging pool + tickets in flight. Main thread
    // only; device-owned, so dropped with the device. Defined in
    // D2DRenderer+Readback.cpp; a shared_ptr, so this file's destructor
    // needs no complete type.
    struct ReadbackStore;
    std::shared_ptr<ReadbackStore> _readbackStore;
    // Histogram passes in flight (#1308), by ticket. Defined in
    // D2DRenderer+Histogram.cpp.
    struct HistogramStore;
    std::shared_ptr<HistogramStore> _histogramStore;
    // ComputeHistogram's pass and its copy into a staging buffer, queued.
    bool QueueHistogramPass(const D3DImmediateContext::Locked& d3d, void* texture, int width, int height,
                            int channel, ComPtr<ID3D11Buffer>& outStaging);
    // The bins pass of ComputeHistogramRange and ComputeHistogramMatch:
    // `tables` 256-bin tables of `texture` (1 luma, 3 R/G/B, 4 alpha) in a
    // fresh zeroed buffer, its SRV for the next pass; null on failure.
    ComPtr<ID3D11ShaderResourceView> CountHistogramTables(const D3DImmediateContext::Locked& d3d,
                                                          void* texture, uint32_t tables);
    // Sized for what was the largest compute cbuffer, ApplyScatterParams with
    // 256 inline instances. Scatter's instances moved to a StructuredBuffer
    // (#1146) and its cbuffer is 64 bytes, so this is now headroom: one
    // buffer, created once. Shrinking it needs every params struct's size
    // first (UploadComputeConstants refuses a larger one and the op falls to
    // its CPU path).
    static constexpr UINT kComputeConstantBufferSize = 16432;

    // Linear/mip-linear clamp sampler for the textured-stamp shape fetch
    // (#309), created on first use. Cached rather than built per dispatch like
    // the older filter kernels do (BlitTextureAffine / ApplyWarp /
    // ApplyTransform / CompileAndRunShader each make a fresh one) because the
    // brush stamp runs PER DAB — a sampler allocation in that loop would be a
    // new per-dab cost on the path we just spent #503 making cheap.
    ComPtr<ID3D11SamplerState> _linearClampSampler;
    ID3D11SamplerState* GetLinearClampSampler();
    // Linear + mip-linear + WRAP — for tileable grain textures sampled
    // band-limited in height mode (#552 anti-aliasing). Clamp would break
    // the tiling at the seam.
    ComPtr<ID3D11SamplerState> _linearWrapSampler;
    ID3D11SamplerState* GetLinearWrapSampler();

    // Bit n: u<n> is an 8-bit UNORM view, compiled as RWTexture2D<unorm float4>.
    // A float4 UAV over UNORM is invalid (debug-layer 2097372, #900).
    struct UavTypes {
        uint8_t unormMask = 0;
    };
    // A braced list, or a span for a count known only at run time.
    template <class T>
    struct List {
        List(std::initializer_list<T> list = {}) : items(list.begin(), list.size()) {}
        List(std::span<T const> span) : items(span) {}
        auto begin() const { return items.begin(); }
        auto end() const { return items.end(); }
        size_t size() const { return items.size(); }
        std::span<T const> items;
    };
    // Slot order; nullptr for a non-texture slot.
    static UavTypes UavTypesOf(List<ID2D1Bitmap1*> slots);
    static bool IsUnormUavFormat(DXGI_FORMAT format);
    static constexpr UavTypes kUnormU0{ 1 };

    // Compile (or fetch cached) compute shader from HLSL source. Returns the
    // ID3D11ComputeShader* (lifetime owned by _computeShaderCache).
    // Uses the system D3DCompiler (d3dcompiler.lib). Compilation errors are
    // logged to stderr in debug builds.
    ID3D11ComputeShader* GetOrCompileComputeShader(const std::string& hlsl,
                                                   const char* entryPoint,
                                                   UavTypes uav = {}, bool prewarmedOnly = false);

    // ---------------------------------------------------------------------
    // Compute-shader pre-warm (#594)
    // ---------------------------------------------------------------------
    // D3DCompile at OPTIMIZATION_LEVEL3 costs 2-144 ms per kernel, and the
    // lazy-on-first-use policy above spent that INSIDE the user's first
    // interaction with each feature: creating a Noise node paid 144 ms for
    // csGenerateNoise, and a Brush node paid 31 ms (csBrushStamp) + 105 ms
    // (csBlendTexturesRegion) in one timer callback. Metal has no twin cost -
    // its pipelines come from a precompiled .metallib - which is why this read
    // as a Windows-only stutter.
    //
    // The fix keeps the lazy path exactly as it was and races it: a background
    // thread runs D3DCompile (pure CPU, no device calls) over the kernel table
    // and parks the bytecode here. A first use that arrives after its kernel is
    // parked skips D3DCompile and only pays CreateComputeShader (<1 ms). A first
    // use that arrives EARLIER still compiles inline - correctness never depends
    // on the warm-up having finished.
    //
    // Only D3DCompile runs off-thread. CreateComputeShader and
    // _computeShaderCache stay main-thread-only, so the D3D device is never
    // touched from the worker.
    void StartComputeShaderPrewarm();
    void StopComputeShaderPrewarm();
    static size_t ComputeShaderCacheKey(const std::string& hlsl, const char* entryPoint, UavTypes uav);
    static std::string WithUavTypes(const std::string& hlsl, UavTypes uav);

    // ---------------------------------------------------------------------
    // Float-store rounding probe (#767, docs/brush-stamp-batch.md point 4)
    // ---------------------------------------------------------------------
    // The fused dab stamp rounds a pixel between two dabs exactly as the
    // target's float store would. How a typed float16 UAV store rounds is not
    // pinned down by D3D11, so ProbeStoreRounding measures it once per device
    // (end of CreateDeviceResources) and the fused kernels round in registers
    // only in a mode the probe matched; anything else keeps the texture round
    // trip. The probe values and classifier are shared with Metal
    // (renderer/StoreRoundingProbe.h).
    StoreRoundingProbe _storeProbe;
    ID3D11Device* _storeProbeDevice = nullptr;   // identity only: the device _storeProbe describes
    bool _forceFusedRoundFence = false;          // tests: SetForceFusedRoundFenceForTests
    std::atomic<uint32_t> _uavRefusals{0};       // tests: ComputeWriteRefusalsForTests
    std::atomic<size_t> _releasedSinceFlush{0};  // ReleaseTexture's budget (D2DRenderer+Memory.cpp, #1277)
    void ProbeStoreRounding();
    // How the fused stamp rounds between dabs on a target of this format:
    // 0 = texture round trip (fence), 1 = toward zero, 2 = nearest even,
    // 3 = none (a 32F store that is exact). Call it before binding compute
    // state: a re-probe binds its own.
    int FusedRoundMode(DXGI_FORMAT format);
    // The fused kernel compiled for one rounding mode (null for no such mode).
    ID3D11ComputeShader* FusedStampShader(bool textured, int roundMode);

    std::unordered_map<size_t, ComPtr<ID3DBlob>> _prewarmedBytecode;
    std::mutex                                   _prewarmMutex;
    std::thread                                  _prewarmThread;
    std::atomic<bool>                            _prewarmCancel{false};
    // Set once the worker has walked the whole table. A lazy compile after this
    // means the table drifted from a call site - see StartComputeShaderPrewarm.
    std::atomic<bool>                            _prewarmDone{false};
    // Variant that surfaces the D3DCompile error to the caller (used by
    // CompileAndRunShader so JS-side `result.error` shows the actual message).
    ID3D11ComputeShader* GetOrCompileComputeShaderWithError(const std::string& hlsl,
                                                            const char* entryPoint,
                                                            std::string& errorOut,
                                                            UavTypes uav = {}, bool prewarmedOnly = false);

    // Upload constant data to _computeConstantBuffer (b0). `size` must be <=
    // kComputeConstantBufferSize and a multiple of 16 bytes.
    bool UploadComputeConstants(const void* data, UINT size);
    // Bind `shader` and dispatch. Refuses a kernel whose b0 is larger than the
    // last upload: it would read bytes nobody wrote. Logs "[compute-cb]" once
    // per kernel; test.ps1 fails a run that prints it.
    void DispatchCompute(ID3D11ComputeShader* shader, UINT x, UINT y, UINT z);
    void RememberComputeKernel(ID3D11ComputeShader* shader, ID3DBlob* bytecode, const char* entry);

    // One compute dispatch (#922 M31): `out` as u0.., `in` then `views` (a
    // buffer, a mip chain) as t0.., a null leaving its slot empty, `samplers`
    // as s0.., params in b0, the shader compiled with UavTypesOf(out). w x h
    // threads in groupSize-square groups, unbound after. False when a view,
    // the shader or the upload fails: the caller takes its CPU path.
    struct ComputePass {
        std::string hlsl;
        const char* entry = nullptr;
        List<ID2D1Bitmap1*> out;
        List<ID2D1Bitmap1*> in;
        List<ID3D11ShaderResourceView*> views;
        List<ID3D11SamplerState*> samplers;
        UINT groupSize = 8;
        bool prewarmedOnly = false; // Accept cached shaders or prewarmed bytecode.
    };
    template <class Params>
    bool RunCompute(const ComputePass& pass, const Params& params, int w, int h) {
        static_assert(sizeof(Params) % 16 == 0, "compute params: a 16-byte multiple");
        return RunCompute(pass, &params, sizeof(Params), w, h);
    }
    bool RunCompute(const ComputePass& pass, const void* params, UINT size, int w, int h);
    // Blur's two GPU passes (D2DRenderer+BlurShaders.cpp).
    bool RunBlurPasses(ID2D1Bitmap1* from, ID2D1Bitmap1* mid, ID2D1Bitmap1* to, int w, int h,
                       float sigma, int radius, bool wrap);

    // Get / create a UAV for the compute-capable bitmap. Returns nullptr if
    // the bitmap's underlying ID3D11Texture2D is missing the
    // D3D11_BIND_UNORDERED_ACCESS bind flag (i.e., it was allocated via the
    // old D2D-only path). The view is created fresh per call — callers may
    // store it for the dispatch's lifetime but should not cache long-term.
    ComPtr<ID3D11UnorderedAccessView> CreateUAVForBitmap(ID2D1Bitmap1* bitmap);

    // Get / create an SRV for the compute-capable bitmap. Mirrors CreateUAVForBitmap.
    ComPtr<ID3D11ShaderResourceView> CreateSRVForBitmap(ID2D1Bitmap1* bitmap);

    // Allocate a compute-capable bitmap (BIND_SHADER_RESOURCE |
    // BIND_UNORDERED_ACCESS | BIND_RENDER_TARGET on the underlying D3D11
    // texture). The returned bitmap can be used both as a D2D draw target and
    // as a compute shader UAV/SRV. Caller owns the AddRef.
    //
    // alphaMode defaults to PREMULTIPLIED (the rest of the renderer's
    // convention). Mask textures pass STRAIGHT — they store (a, a, a, a)
    // semantically as raw alpha, not as a premultiplied color × alpha.
    //
    // format defaults to RGBA8_UNORM. R16G16B16A16_FLOAT / R32G32B32A32_FLOAT
    // are the #429/#430 data-intermediate formats (16F height ramps, 32F AEDT
    // seed coords); float bitmaps skip BITMAP_OPTIONS_TARGET — they are
    // compute intermediates, drawable as a D2D source but never a D2D target.
    ID2D1Bitmap1* AllocComputeBitmap(int width, int height,
                                      D2D1_ALPHA_MODE alphaMode = D2D1_ALPHA_MODE_PREMULTIPLIED,
                                      DXGI_FORMAT format = DXGI_FORMAT_R8G8B8A8_UNORM);

    // Convention for the `TryCompute*` family: these write raw pixels to
    // their output bitmap; they DO NOT honour `_currentOpacity` or any
    // brush-side colour adjustment. Opacity is applied later when the
    // bitmap is consumed by D2D (e.g. `DrawTexturedQuad` with the
    // current brush + opacity). Don't copy the `TryDrawTrianglesWithAlphaD3D11`
    // pattern (which bakes `color.a * _currentOpacity` into vertex colour)
    // into a compute path — they're two different contracts.

    // Clear a compute-capable bitmap to (r,g,b,a) straight RGBA via the
    // first HLSL kernel (#162 proof of concept). Returns false if the
    // bitmap isn't compute-capable or the dispatch fails — callers should
    // fall back to D2D Clear() in that case.
    bool TryComputeClear(ID2D1Bitmap1* bitmap, float r, float g, float b, float a);

    // Blend `base` and `top` (premul RGBA8) into `output` via HLSL compute.
    // All three must be RGBA8 with the right bind flags (output: UAV;
    // base/top: SRV). Returns false if any input/output is missing the
    // required flags or the dispatch fails — caller should fall back to
    // the CPU `BlendOver` path. (w, h) is the output dimensions; reads
    // beyond either input's extent return zero (matches MTL semantics).
    bool TryComputeBlendTextures(ID2D1Bitmap1* output, ID2D1Bitmap1* base,
                                  ID2D1Bitmap1* top, int blendMode,
                                  float opacity, int w, int h);

    // Rotated/scaled affine blit of src into a dst-rect of dest, with 4x
    // rotated-grid SSAA + bilinear src sampling (mirrors the Metal
    // `blitTextureAffine` kernel). Reads base from dest (read_write UAV),
    // samples src via a linear-clamp sampler, composites with the shared
    // blend helpers. Clamps the dispatched rect to dest bounds internally
    // (logical centre preserved). Returns false (-> CPU fallback) when dest
    // isn't UAV-capable, src isn't SRV-capable, or dest == src.
    bool TryComputeBlitTextureAffine(ID2D1Bitmap1* dest, ID2D1Bitmap1* src, ID2D1Bitmap1* clip,
                                      int dstX, int dstY, int dstW, int dstH,
                                      float scaleX, float scaleY, float rotation,
                                      int blendMode, float opacity);

    // One-batch compositeLayers dispatch (#203). Caller is responsible
    // for layerCount ≤ 16 and validated dimensions/non-null textures;
    // public CompositeLayers handles the >16 chunking + clip-mask
    // safety on top. UAV/SRV aliasing (any layer.texture == output)
    // is handled via a LayerIsDestMask bitfield in the cbuffer — the
    // C++ side leaves that SRV slot null and the kernel reads from
    // RWDst for the aliased layer(s).
    bool TryComputeCompositeLayers(ID2D1Bitmap1* output,
                                    const LayerCompositeInput* layers,
                                    int layerCount,
                                    int width, int height,
                                    const CompositeRegion* region);

    // Bilinear resize (#503). Explicit 4-tap twin of Mac's hardware-sampler
    // `resizeTexture` kernel. Requires an RGBA8 input (a BGRA8 SRV would
    // resize with swapped channels); otherwise the caller's CPU path runs.
    bool TryComputeResizeTexture(ID2D1Bitmap1* output, ID2D1Bitmap1* input,
                                 int srcW, int srcH, int dstW, int dstH);

    bool TryComputeGenerateGradient(ID2D1Bitmap1* output, int gradientType, float angle,
                                     float centerX, float centerY,
                                     const float* stops, int stopCount,
                                     const GradientGeometry* geometry, int w, int h,
                                     bool float32);



    // Procedural noise on the GPU. Mirrors the Mac MSL `generateNoise`
    // kernel: Perlin / Simplex / Voronoi (F1, F2, F2-F1) / white noise,
    // optional fBM over `octaves`, anisotropic XY scale. Returns a fresh
    // compute-capable bitmap at refcount 1 on success, nullptr on failure
    // (caller falls back to the CPU Perlin path).
    ID2D1Bitmap1* TryComputeGenerateNoise(int width, int height, int noiseType,
                                           float scale, float scaleY,
                                           int seed, int octaves, float persistence,
                                           float offsetX, float offsetY,
                                           int voronoiMode,
                                           float lacunarity = 2.0f, float warp = 0.0f,
                                           int fractal = 0, bool tile = false,
                                           bool float32 = false);

    // SDF shape generator. Mirrors the Mac MSL `generateSDFShape` kernel:
    // 19 IQ primitives via `evaluateSDFShape`, automatic ~1.5px AA, dual
    // outputs (grayscale SDF at u0, premultiplied colored image at u1).
    // Both outputs are fresh compute-capable bitmaps written through the
    // out params at refcount 1. Returns false on device/dispatch failure
    // (no inputs, so unlike the Apply* family there is no format-driven
    // fallback path — Mac behaves the same when its pipeline is missing).
    bool TryComputeGenerateSDFShape(int width, int height, int shapeType,
                                     float size, float edgeBand, float rotation,
                                     float offsetX, float offsetY,
                                     float paramA, float paramB, float paramC, float paramD,
                                     const Color& fillColor, const Color& edgeColor,
                                     const Color& bgColor,
                                     ID2D1Bitmap1** sdfOut, ID2D1Bitmap1** imageOut,
                                     bool float32 = false, bool stretch = false);

    // Stamp-instancing scatter compositor. Mirrors the Mac MSL
    // `applyScatter` kernel: per-tile cull of the instance list (no cap,
    // #1146), then a per-pixel loop over the tile's instances,
    // rotated-AABB rejection, nearest-neighbour stamp sampling, straight
    // (non-premul) RGB over-compositing onto the bg color, plus a second
    // per-instance ID-color output gated on stamp alpha >= 0.5. Writes two
    // fresh compute bitmaps through the out params. Requires the stamp to
    // be RGBA8 + SRV-capable; returns false otherwise (caller falls back
    // to the CPU port).
    bool TryComputeApplyScatter(ID2D1Bitmap1* stamp,
                                 int outWidth, int outHeight,
                                 const float* instanceData, int instanceCount,
                                 const Color& bgColor, int blendMode,
                                 bool wrap, ID2D1Bitmap1* mask,
                                 const ScatterAngleMap& angle,
                                 const ScatterAtlas& atlas,
                                 const ScatterPlace& place,
                                 ID2D1Bitmap1** imageOut, ID2D1Bitmap1** idOut);

    // Round brush dab (no shape texture) into `canvas` via HLSL compute.
    // Reads/writes the same texture as a UAV, dispatches over the brush
    // bbox only. Mirrors Mac's `brushStamp` MSL kernel — same hardness
    // falloff, same 3 blend modes (normal / erase / stroke-layer), same
    // stroke-layer compositing across the 6 watercolor renderingModes,
    // optional grain (paper-texture) modulation.
    // `maskTex` is optional (lasso selection mask, R-channel sampled).
    // `grainTex` is optional (paper texture, R-channel sampled).
    // Returns false if `canvas` isn't UAV-capable or a supplied auxiliary
    // texture (mask / grain) isn't SRV-capable — caller falls back to
    // the CPU readback path.
    bool TryComputeBrushStamp(ID2D1Bitmap1* canvas, ID2D1Bitmap1* maskTex,
                               ID2D1Bitmap1* grainTex,
                               float x, float y, float radius, float hardness,
                               float r, float g, float b, float a,
                               float opacity, int blendMode, int renderingMode,
                               float grainDepth, float grainScale,
                               int grainMode, float grade,
                               float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                               float buildup = 0.0f, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f,
                               int aliasedShape = 0, float grainMovement = 0.0f);

    // Textured brush dab into `canvas` via HLSL compute. Same falloff /
    // blend / grain semantics as `TryComputeBrushStamp`, but the dab's
    // silhouette is sampled from `shapeTex` (rotated by `rotation`
    // radians, .r channel as alpha mask). Requires shapeTex to be
    // SRV-capable.
    bool TryComputeBrushStampTextured(ID2D1Bitmap1* canvas, ID2D1Bitmap1* shapeTex,
                                       ID2D1Bitmap1* maskTex,
                                       ID2D1Bitmap1* grainTex,
                                       float x, float y, float radius, float hardness,
                                       float r, float g, float b, float a,
                                       float opacity, int blendMode, float rotation,
                                       int renderingMode,
                                       float grainDepth, float grainScale,
                                       int grainMode, float grade,
                                       float roundness = 1.0f, bool flipX = false, bool flipY = false,
                                       float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                                       float buildup = 0.0f, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f,
                                       float grainMovement = 0.0f);

    // Retouch ops via HLSL compute (#334). Scoped to the brush bbox — no
    // readback — matching the Metal kernels + TryComputeBrushStamp. Each
    // returns false (and the public op falls back to its CPU path) if the
    // canvas isn't UAV-capable or a required color source isn't RGBA8
    // (an SRV on a BGRA8 bitmap would swap channels). `sourceTex`/`blurredTex`
    // are the pre-stroke snapshot + its low-pass; `maskTex` clips the WRITE side.
    // Smudge drags pixels along the stroke: for each pixel in the dab it
    // samples the canvas at the same offset from the PREVIOUS dab centre and
    // lerps toward it. Source and destination are the SAME texture (matching
    // the MSL kernel's `access::read_write`), so the canvas must be RGBA8 —
    // the UAV's typed read/store would swap channels on a BGRA8 bitmap.
    // `maskTex` clips both the write side and the source side.
    bool TryComputeBrushSmudge(ID2D1Bitmap1* canvas, ID2D1Bitmap1* maskTex,
                               float curX, float curY, float prevX, float prevY,
                               float radius, float hardness,
                               float strength, float opacity);
    // Wet-mix dab (twin of MetalRenderer's brushStampWet). u0 = the wet
    // buffer (a copy of the layer, RGBA16F or RGBA8), u1 = the coverage
    // buffer, u2 = the pickup buffer, u3 = its opaque-reference load (#682);
    // all must be UAV-capable and RGBA-ordered. Returns false so the public op
    // takes its deposit-only fallback.
    bool TryComputeBrushStampWet(ID2D1Bitmap1* wet, ID2D1Bitmap1* coverage,
                                 ID2D1Bitmap1* pickup, ID2D1Bitmap1* pickupRef,
                                 ID2D1Bitmap1* wetSnap, ID2D1Bitmap1* depSnap,
                                 ID2D1Bitmap1* pickupSnap,
                                 ID2D1Bitmap1* shapeTex, ID2D1Bitmap1* grainTex,
                                 ID2D1Bitmap1* maskTex, const WetStampParams& p);
    // The dispatch shared by the in-place op (scratch dst, then copy back)
    // and the live-preview region op (separate dst, region only).
    bool DispatchWetEdges(ID2D1Bitmap1* src, ID2D1Bitmap1* dst,
                          int x, int y, int w, int h, float strength);
    bool DispatchBurntEdges(ID2D1Bitmap1* stroke, ID2D1Bitmap1* blurred,
                            float strength, int blendMode,
                            int x, int y, int w, int h);
    bool TryComputeBrushClone(ID2D1Bitmap1* canvas, ID2D1Bitmap1* sourceTex,
                              ID2D1Bitmap1* maskTex,
                              float curX, float curY, float offX, float offY,
                              float radius, float hardness, float opacity);
    bool TryComputeBrushHeal(ID2D1Bitmap1* canvas, ID2D1Bitmap1* sourceTex,
                             ID2D1Bitmap1* blurredTex, ID2D1Bitmap1* maskTex,
                             float curX, float curY, float offX, float offY,
                             float radius, float hardness, float opacity);
    bool TryComputePoissonHeal(ID2D1Bitmap1* canvas, ID2D1Bitmap1* snapshotTex,
                               float offX, float offY,
                               int x0, int y0, int x1, int y1, int iterations);
    // Separable Gaussian via two compute passes (H then V). Returns a new
    // UAV-capable RGBA8 bitmap, or nullptr to fall back to the CPU blur.
    ID2D1Bitmap1* TryComputeBlur(ID2D1Bitmap1* sourceTex, float sigma);

    // A blurred backdrop handed back by TryApplyBackdropBlur(..., deferred)
    // instead of drawn: the caller draws it at `at` (physical pixels, identity
    // transform) inside the faded layer it pushes next, as Metal does
    // (PushCompositingLayer says why). Modulated by effectiveOpacity; a
    // deferred call never writes the frozen cache.
    struct DeferredBackdrop {
        ComPtr<ID2D1Image> image;
        D2D1_POINT_2F at = { 0.0f, 0.0f };
    };

    // Backdrop blur — captures the back-buffer region under `elementRect`,
    // Gaussian-blurs it, and draws the blurred copy back at the same
    // position. Called from PushCompositingLayer before the actual
    // PushLayer so the element's own (semi-transparent) bg + content
    // composite on top of the blurred backdrop, giving the frosted-glass
    // look the Mac side gets via MSAA-resolve + separable compute blur.
    // Returns true on success; false silently falls through to the
    // unblurred path so a malformed element never breaks the frame.
    //
    // When `frozen` is true and `cacheKey` is non-null, the blurred
    // result is cached keyed by cacheKey and reused on subsequent calls
    // (matching MetalRenderer's `_frozenBackdropCache`). Cache hit skips
    // both the parent-region capture and the Gaussian effect entirely
    // — used for static frosted-glass chrome where the underlying
    // pixels are conceptually fixed at first frame.
    // effectiveOpacity: the element's group opacity × the PushOpacity chain
    // (_currentOpacity). The blurred composite lands on the parent target
    // BEFORE the opacity PushLayer, so it must be modulated here — Metal
    // draws the backdrop inside the compositing layer and gets this for
    // free at PopCompositingLayer (#482). At < 1 the frozen-cache write is
    // skipped: the target region holds an opacity-mixed composite, and
    // caching it would replay the mix at full strength on later frames.
    bool TryApplyBackdropBlur(const Rect& elementRect, float blurRadius,
                                bool frozen = false,
                                const void* cacheKey = nullptr,
                                float effectiveOpacity = 1.0f,
                                DeferredBackdrop* deferred = nullptr);

    // Frozen-backdrop cache (matches MetalRenderer's `_frozenBackdropCache`).
    // Each entry holds the post-blur bitmap + its pixel dimensions; a cache
    // hit matches on dimensions only (Mac semantic — a frozen element that
    // animates position keeps reusing the cached blur). A resize implicitly
    // invalidates by dimension mismatch.
    struct FrozenBackdrop {
        ComPtr<ID2D1Bitmap1> bitmap;
        int width = 0;
        int height = 0;
    };
    std::unordered_map<const void*, FrozenBackdrop> _frozenBackdropCache;

    // Retained layers (#1116, D2DRenderer+Retained.cpp): per key, the back
    // buffer's pixels under a box, the device rect they came from and the
    // clip they were kept under.
    struct RetainedLayer {
        ComPtr<ID2D1Bitmap1> bitmap;
        int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
        bool hasClip = false;
        D2D1_RECT_F clip = {};
        uint64_t lastFrame = 0;
    };
    std::unordered_map<uint64_t, RetainedLayer> _retainedLayers;
    uint64_t _retainFrame = 0;  // rendered frames, for releasing idle pictures
    // The device rect a picture of `rect` covers, false where a copy would
    // not land on the same pixels. Purge: release the pictures no frame drew
    // lately, or all.
    bool RetainedDeviceRect(const Rect& rect, int& x0, int& y0, int& x1, int& y1) const;
    void PurgeRetainedLayers(bool all);
    // Frees the mesh pass's kept targets no pass drew into lately, and a
    // large pass's once its second is up (#1279).
    void TrimMeshTargets();
    // Counts bytes just released toward ReleaseTexture's flush budget, and
    // flushes past it (D2DRenderer+Memory.cpp, #1277).
    void NoteReleasedBytes(size_t bytes);
    // Submits the immediate context's queued work now, so what was released
    // is destroyed, and starts the budget again.
    void FlushReleased();
    // The mesh pass's deadline trim (#1279): `bytes` just released, given
    // back to the system now (ClearState, Flush, IDXGIDevice3::Trim), or, with
    // no IDXGIDevice3, counted toward the budget as any release is.
    void TrimReleased(size_t bytes);

    // Blend mode on a compositing layer (#642). One entry per
    // PushCompositingLayer call, inactive unless that layer actually blends,
    // so Push and Pop stay paired however the layer was taken.
    //
    // An active entry means the layer's content is being drawn into `content`
    // (its own target) rather than into a PushLayer, because the blend needs
    // the layer in isolation: the composite at pop is
    // BlendTextures(backdrop, content) and the result REPLACES the region.
    struct BlendLayerState {
        bool active = false;
        ComPtr<ID2D1Bitmap1> backdrop;      // what was under the layer, at push
        ComPtr<ID2D1Bitmap1> content;       // the layer's own draws, transparent bg
        ComPtr<ID2D1Image> savedTarget;     // restored at pop
        D2D1_MATRIX_3X2_F savedTransform;   // _currentTransform before the offset
        float savedOpacity = 1.0f;
        bool pushedMaskLayer = false;       // a mask rides inside the content target
        int blendMode = 0;
        float opacity = 1.0f;               // rides the BLEND, not the draw
        int ix = 0, iy = 0, rw = 0, rh = 0; // region, in the parent target's pixels
    };
    std::vector<BlendLayerState> _blendLayers;
    // Capture the parent target's pixels under a physical-pixel region into a
    // fresh compute-capable bitmap (#642). Shared shape with the backdrop-blur
    // capture, but lands RGBA8 (SRV/UAV) so the blend kernel can read it.
    ComPtr<ID2D1Bitmap1> CaptureTargetRegion(ID2D1Bitmap1* source, int ix, int iy,
                                             int rw, int rh);
    // Set up the offscreen content target for a blended layer. Returns false
    // (leaving nothing pushed) when the layer cannot blend, in which case the
    // caller takes the ordinary PushLayer path.
    bool BeginBlendLayer(const CompositingLayerSpec& spec, BlendLayerState& out,
                         ID2D1BitmapBrush1* maskBrush);
    // Blend the captured content onto the captured backdrop and write the
    // result back over the region.
    void EndBlendLayer(BlendLayerState& state);
    // One textured quad in this frame's stats, as DrawTexturedQuad counts it.
    // A layer composited back onto its parent counts as one too: that is the
    // DrawTexturedQuad MetalRenderer::PopCompositingLayer draws.
    void CountTexturedQuad();
    // DrawTexturedQuad with a tint or luminanceAsAlpha (#986), through
    // _imageTintEffect. False when the effect cannot be made: the caller then
    // draws the bitmap as stored.
    bool DrawTintedBitmap(ID2D1Bitmap* bitmap, const D2D1_RECT_F& destRect, const Color& tint,
                          float opacity, bool luminanceAsAlpha, bool nearest);
    // FillCheckerRect's tile brush for the colour pair, made on first use and
    // again when the pair changes (D2DRenderer+Checker.cpp). Null on failure.
    ID2D1BitmapBrush* CheckerTileBrush(const Color& light, const Color& dark);

public:
    D2DRenderer();
    ~D2DRenderer() override;

    bool Initialize(HWND hwnd);
    // A headless host (WindowsHeadlessHost.h): no window. The frame target is
    // an offscreen texture of `width` x `height` physical pixels at `scale`
    // (the board's points times its backing scale); Resize takes physical
    // pixels, as from a window.
    // `cpuDevice` (--light): the device is WARP, the CPU rasterizer, so the
    // run never touches the graphics card.
    bool InitializeOffscreen(int width, int height, float scale, bool cpuDevice = false);
    bool IsOffscreen() const { return _offscreen; }
    void Shutdown();

    // IRenderer interface

    // Debug visualization
    void SetDebugMode(DebugMode mode) override;
    DebugMode GetDebugMode() const override;
    void ToggleDebugMode() override;

    // Frame lifecycle
    bool BeginFrame() override;
    void EndFrame() override;
    void Resize(int width, int height) override;
    // Tests: hold a back-buffer reference, as a leaked one would, so
    // ResizeBuffers returns DXGI_ERROR_INVALID_CALL (#983).
    void HoldBackBufferForTests(bool hold);
    // Test only: told after each Present (the web video lag pin).
    void SetPresentObserverForTests(std::function<void(unsigned, IDXGISwapChain*)> observer) { _presentObserverForTests = std::move(observer); }

    // Primitives
    void FillRect(const Rect& rect, const Color& color) override;
    void FillRoundedRect(const Rect& rect, float radius, const Color& color) override;
    void FillRoundedRect(const Rect& rect, const CornerRadii& radii, const Color& color) override;
    void StrokeRect(const Rect& rect, float strokeWidth, const Color& color) override;
    void StrokeRoundedRect(const Rect& rect, float radius, float strokeWidth, const Color& color) override;
    void StrokeRoundedRect(const Rect& rect, const CornerRadii& radii, float strokeWidth, const Color& color) override;

    // Shadows and effects
    void FillRoundedRectShadow(const Rect& rect, float radius, const BoxShadow& shadow) override;
    void FillRoundedRectGlow(const Rect& rect, float radius, const Glow& glow) override;

    // Gradients
    void FillRoundedRectLinearGradient(const Rect& rect, float radius, const LinearGradient& gradient) override;
    void FillRoundedRectRadialGradient(const Rect& rect, float radius, const RadialGradient& gradient) override;
    void FillRoundedRectLinearGradient(const Rect& rect, const CornerRadii& radii, const LinearGradient& gradient) override;
    void FillRoundedRectRadialGradient(const Rect& rect, const CornerRadii& radii, const RadialGradient& gradient) override;
    void FillCheckerRect(const Rect& rect, float cellWidth, float cellHeight,
                         const Color& light, const Color& dark) override;

    // Clipping
    void PushClip(const Rect& rect) override;
    void PopClip() override;
    bool IsRectOutsideDrawArea(const Rect& localRect) const override;
    void PushRoundedClip(const Rect& rect, float cornerRadius) override;
    void PopRoundedClip() override;

    // Transformations
    void PushTransform(const Transform2D& transform, const Rect& elementRect) override;
    void ApplyCurrentTransformToContext();
    void PopTransform() override;

    // Opacity
    void PushOpacity(float opacity) override;
    void PopOpacity() override;
    float GetCurrentOpacity() const override;

    // Compositing layer (group opacity, blur, backdrop blur, layer mask)
    void PushCompositingLayer(const CompositingLayerSpec& spec) override;
    void PopCompositingLayer() override;
    void InvalidateFrozenBackdrop(const void* cacheKey) override;
    size_t GetFrozenBackdropCacheSize() const override { return _frozenBackdropCache.size(); }
    Size GetFramebufferSize() const override;

    // Textures
    void DrawTexturedQuad(const Rect& rect, void* texture, const Color& tint = Color::White(), bool luminanceAsAlpha = false, TextureFilter filter = TextureFilter::Default) override;

    // Image loading
    void* LoadImageFromFile(const std::string& path) override;
    void* LoadImageFromData(const uint8_t* data, size_t length) override;
    void ReleaseTexture(void* texture) override;   // D2DRenderer+Memory.cpp (#1277)
    Size GetTextureSize(void* texture) override;

    // Async image loading support
    DecodedImage DecodeImageFromFile(const std::string& path) override;
    bool DecodeStoredImage(const std::string& path, int maxSide, StoredImage& out) override;   // D2DRenderer+StoredImage.cpp
    DecodedImage DecodeImageFromData(const uint8_t* data, size_t length) override;
    bool ProbeImageSize(const std::string& path, int& width, int& height) override;
    std::vector<AnimatedImageFrame> DecodeAnimatedImageFrames(const uint8_t* data, size_t length, int maxFrames) override;
    bool DecodesToBGRA() const override { return true; }   // WIC 32bppPBGRA
    void* UploadTexture(const DecodedImage& image) override;

    // Path rendering
    void DrawTriangles(const float* vertices, size_t vertexCount,
                       const uint32_t* indices, size_t indexCount,
                       const Color& color, float offsetX = 0, float offsetY = 0) override;
    void DrawTrianglesWithAlpha(const float* vertices, const float* alphas, size_t vertexCount,
                                const uint32_t* indices, size_t indexCount,
                                const Color& color, float offsetX = 0, float offsetY = 0) override;

    // Screenshot and pixel reading
    bool CaptureScreenshot(const std::string& path) override;
    bool ReadPixel(int x, int y, uint8_t* rgba) override;
    bool ReadDevicePixel(int px, int py, uint8_t* rgba) override;
    bool ReadTextureData(void* texture, int width, int height, uint8_t* pixelData) override;
    bool ReadTextureDataFloat(void* texture, int width, int height, float* out) override;
    // Async readback (#766, IRenderer.h): a copy into a pooled D3D11 staging
    // texture behind everything queued, collected by an event query.
    uint64_t BeginReadback(void* texture, int width, int height) override;
    ReadbackState PollReadback(uint64_t ticket, ReadbackView& out) override;
    ReadbackState WaitReadback(uint64_t ticket, ReadbackView& out) override;
    void CancelReadback(uint64_t ticket) override;
    // Tell EndFrame to copy the back buffer to _readbackBitmap before
    // Present so the next ReadPixel/screenshot can sample stable pixels.
    bool CaptureRetainedLayer(uint64_t key, const Rect& rect) override;
    bool DrawRetainedLayer(uint64_t key, const Rect& rect) override;
    void ReleaseRetainedLayer(uint64_t key) override;
    size_t GetRetainedLayerBytes() const override;

    void RequestReadback() override { _readbackRequested = true; }
    bool ReadbackFrame(std::vector<uint8_t>& bgra, int& width, int& height) override;

    // Image export — PNG/JPEG/TIFF via WIC, WebP via libwebp. EXR not yet
    // (would need vendored OpenEXR like the Mac side, deferred).
    bool ExportTextureToFile(void* texture, int width, int height,
                             const std::string& path, const std::string& format,
                             int quality, bool straight) override;

    // Procedural textures, blending, blits and texture creation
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
                           void* destTexture = nullptr,
                           const CompositeRegion* region = nullptr) override;
    void BlitTexture(void* destTexture, void* srcTexture,
                      int dstX, int dstY, int srcX, int srcY,
                      int w, int h,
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
    // Direct2D twin of MetalRenderer::RenderVectorPathsToTexture (#625): path
    // geometry drawn straight into a compute-capable premultiplied bitmap.
    void* RenderVectorPathsToTexture(const std::vector<VectorRasterPath>& paths,
                                     int width, int height, float scale) override;
    // D3D11 twin of MetalRenderer::RenderMeshView (core/MeshView.h):
    // D2DRenderer+Mesh.cpp. A +1 ID2D1Bitmap1* (premultiplied RGBA8) the
    // caller registers, or nullptr.
    void* RenderMeshView(const MeshDrawList& list, const MeshViewSpec& spec) override;
    // The same pass into `reuse` (a bitmap this returned before) when it has
    // the spec's size, returned as itself; else a new +1 bitmap. The
    // supersample and depth targets are kept between passes at one size.
    void* RenderMeshViewReusing(const MeshDrawList& list, const MeshViewSpec& spec, void* reuse) override;
    // Kept surfaces (core/MeshView.h, MeshSurfaceDraw): immutable D3D11
    // buffers made once, drawn instanced by RenderMeshViewDraws (Metal's twin).
    void* CreateMeshSurface(const MeshDrawList& list) override;
    void ReleaseMeshSurface(void* surface) override;
    void* RenderMeshViewDraws(const MeshDrawList& overlay, const MeshSurfaceDraw* draws, size_t drawCount,
                              const MeshViewSpec& spec, void* reuse) override;
    // The kept targets of a pass larger than the window, freed a second after
    // the last such pass (D2DRenderer+Mesh.cpp, Metal's twin, #1279).
    std::optional<std::chrono::steady_clock::time_point> NextDeadline() const override;
    void ServiceDeadline() override;
    // The one pass behind the three above (D2DRenderer+Mesh.cpp).
    void* RenderMeshPass(const MeshDrawList& list, const MeshSurfaceDraw* draws, size_t drawCount,
                         const MeshViewSpec& spec, void* reuse);

    // Render a DirectWrite text layout into a standalone RGBA8 texture with a
    // transparent background and premultiplied alpha (#419 Text node; backs
    // DirectWriteEngine::RenderToTexture). `textLayout` is an IDWriteTextLayout*
    // (void* to keep the header dwrite-free, matching DrawText). The layout is
    // drawn at (originX, originY) - the caller's padding offset - with `color`
    // baked into the pixels (no _currentOpacity). Returns a +1 ID2D1Bitmap1*
    // the caller owns (registry-compatible), or nullptr on failure.
    void* RenderTextLayoutToTexture(void* textLayout, int width, int height,
                                    const Color& color, float originX, float originY);

    // Filter operations
    void* ApplyBlur(void* texture, float radius, int quality, bool wrap) override;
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
    bool ApplyChannelSplit(void* texture, void*& rOut, void*& gOut, void*& bOut, void*& aOut) override;
    void* ApplyChannelMerge(void* rTex, void* gTex, void* bTex, void* aTex, int width, int height) override;
    void* ApplyTile(void* texture, int repeatX, int repeatY,
                    float offsetX, float offsetY, bool mirror) override;
    void* ApplyGradientMap(void* texture, const float* stops, int stopCount, const float* stopAlphas) override;
    void* ApplyFloodFillRandomGrayscale(void* texture, float bias, float range,
                                        uint32_t seed) override;
    bool ApplyScatter(void* stampTexture, int outWidth, int outHeight,
                      const float* instanceData, int instanceCount,
                      const Color& bgColor, int blendMode,
                      bool wrap, void* maskTexture,
                      const ScatterAngleMap& angle,
                      const ScatterAtlas& atlas,
                      const ScatterPlace& place,
                      void** imageOut, void** idOut) override;
    bool ApplyParticles(int outWidth, int outHeight,
                        const float* particleData, int particleCount,
                        int shapeType, const Color& color, const Color& bgColor,
                        int blendMode,
                        void** imageOut, void** idOut) override;
    void* ApplyHSLAdjust(void* texture, float hue, float saturation, float lightness,
                         float targetHue, float targetRange, float targetFalloff) override;
    void* ApplyWarp(void* texture, void* mapTexture, float strength, bool wrap) override;
    bool GenerateSDFShapeTexture(int width, int height, int shapeType,
                                  float size, float edgeBand, float rotation,
                                  float offsetX, float offsetY,
                                  float paramA, float paramB, float paramC, float paramD,
                                  const Color& fillColor, const Color& edgeColor, const Color& bgColor,
                                  void** sdfOut, void** imageOut,
                                  bool float32 = false, bool stretch = false) override;

    // Brush painting operations
    void* CreateBlankTexture(int width, int height, float r, float g, float b, float a) override;
    void* CreateBlankTextureF16(int width, int height, float r, float g, float b, float a) override;
    void BrushStamp(void* texture, float x, float y, float radius, float hardness,
                    float r, float g, float b, float a, float opacity, int blendMode,
                    int renderingMode,
                    void* grainTex, int grainW, int grainH,
                    float grainDepth, float grainScale,
                    int grainMode, float grade,
                    void* maskTex,
                    float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                    float buildup = 0.0f, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f,
                    int aliasedShape = 0, float grainMovement = 0.0f) override;
    void BrushStampTextured(void* texture, void* shapeTex, float x, float y, float radius,
                            float hardness, float r, float g, float b, float a,
                            float opacity, int blendMode, float rotation,
                            int renderingMode,
                            void* grainTex, int grainW, int grainH,
                            float grainDepth, float grainScale,
                            int grainMode, float grade,
                            void* maskTex,
                            float roundness = 1.0f, bool flipX = false, bool flipY = false,
                            float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                            float buildup = 0.0f, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f, float grainMovement = 0.0f) override;
    void BrushStampBatch(void* texture, int count,
                          const float* xs, const float* ys,
                          const float* sizes, const float* opacities,
                          float hardness,
                          float r, float g, float b, float a,
                          int blendMode, int renderingMode,
                          void* grainTex,
                          float grainDepth, float grainScale,
                          int grainMode, float grade,
                          void* maskTex,
                          float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                          const float* buildups = nullptr, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f,
                          int aliasedShape = 0, float grainMovement = 0.0f) override;
    const StoreRoundingProbe& GetStoreRoundingProbe() const override { return _storeProbe; }
    void SetForceFusedRoundFenceForTests(bool on) override { _forceFusedRoundFence = on; }
    uint32_t ComputeWriteRefusalsForTests() const override { return _uavRefusals.load(); }
    double GPUBytesAllocatedForTests() const override;   // D2DRenderer+Memory.cpp
    void TrimFreedGPUMemoryForTests() override;
    double DrawableBytesForTests() const override { return 0; }   // the swap chain's buffers come with it
    int HoldDrawablesForTests(int) override { return -1; }
    double MeshTargetBytesForTests() const override;     // D2DRenderer+Mesh.cpp
    void BrushStampTexturedBatch(void* texture, void* shapeTex, int count,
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
    // Retouch ops (#334). All dispatch HLSL compute scoped to the dab bbox
    // (ports of MetalRenderer's brushClone / brushHeal / poissonHealStep);
    // the straight-RGBA WithReadback CPU paths remain as the fallback for
    // non-UAV-capable / BGRA8 bitmaps. BrushSmudge joined them under #503 —
    // it was the last one still taking a full-canvas readback per dab.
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
    // Watercolor edge effects (ports of MetalRenderer's wetEdgesApply /
    // burntEdgesApply). No CPU fallback: a non-UAV-capable stroke buffer
    // leaves the effect off, as before the port.
    void ApplyWetEdges(void* texture, float strength) override;
    void ApplyWetEdgesRegion(void* src, void* dst, int x, int y, int w, int h,
                             float strength) override;
    void ApplyBurntEdges(void* texture, float strength, int blendMode) override;
    // Separable Gaussian blur (CPU fallback, #334/#162). Returns a new bitmap
    // owned by the caller. Used by heal tone-matching + watercolor wetBlur.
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

    // FPS (for interface compliance)
    void SetFPS(float fps) override { _currentFPS = fps; }
    void SetFrameTiming(int64_t layoutUs, int64_t renderUs) override {
        _lastLayoutTimeUs = layoutUs;
        _lastRenderTimeUs = renderUs;
    }
    RenderStats GetRenderStats() const override { return _lastStats; }

    // Accessors
    ID2D1DeviceContext* GetD2DContext() const { return _d2dContext.Get(); }
    ID3D11Device* GetD3DDevice() const { return _d3dDevice.Get(); }
    D3DImmediateContext::Locked LockD3DContext() const { return _d3dContext.Lock(); }
    // Waitable handle for the FRAME_LATENCY_WAITABLE swap chain. Returns
    // nullptr if the swap chain was created without the flag (older Windows
    // path) — callers should treat that case as "no pacing, render whenever
    // dirty." See WindowsFrameLoop.cpp for the consumer.
    HANDLE GetFrameLatencyWaitable() const { return _frameLatencyWaitable; }
    // Swap-chain Present calls so far.
    uint64_t GetPresentCount() const { return _presentCount; }
    // Whether DXGI's frame statistics keep up with our presents (within 3).
    // Context only (#1305): a covered window has them stop, but so did a
    // fully uncovered one on a second display (set E, 22 Nov 2026), so they
    // do not say whether the window is seen. *lag: how far behind, -1 if unread.
    bool FrameStatisticsLive(int* lag) const;
    // The frame slot. A successful wait on the waitable takes one count of
    // DXGI's frame-latency semaphore, and only a presented frame gives it
    // back, as it retires. So: one successful wait per Present. The slot a
    // wait took is held until the next Present (wherever it is made) uses
    // it, and WinMain waits only when no slot is held: a pass that waited
    // and then drew nothing (a clean app, so Render presented nothing)
    // leaves the slot to the next pass that draws. Waiting again instead
    // found the count gone and ran out WinMain's 100 ms cap (b074107f).
    bool FrameSlotHeld() const { return _frameSlotHeld; }
    // WinMain's wait reports here: Begun before its first try, Taken on
    // success. A wait begun with a slot already held is the invariant broken
    // (unpairedWaits), whatever that wait then returns.
    void NoteFrameSlotWaitBegun() { if (_frameSlotHeld) ++_frameSlotStats.unpairedWaits; }
    void NoteFrameSlotTaken() { _frameSlotHeld = true; ++_frameSlotStats.waits; }
    FrameSlotStats GetFrameSlotStats() const override {
        FrameSlotStats s = _frameSlotStats;
        s.presents = _presentCount;
        return s;
    }
    float GetDpiScale() const { return _dpiScale; }
    float GetDevicePixelRatio() const override { return _dpiScale; }
    int GetWidth() const { return _width; }
    int GetHeight() const { return _height; }

    // Helper for text engine
    void DrawText(const Rect& rect, void* textLayout, const Color& color);
    // Glyph-level twin of DrawText, for the terminal's grid-exact cell
    // positioning (#561 DrawMonospaceCells). Takes an already-shaped
    // DWRITE_GLYPH_RUN (as void* so the header stays dwrite-free) and a
    // baseline origin the caller computed; inherits the context's text
    // antialias mode, so it renders identically to the DrawTextLayout path.
    void DrawGlyphRun(float baselineX, float baselineY, const void* glyphRun,
                      int measuringMode, const Color& color);
};

} // namespace magerie
