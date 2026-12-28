#pragma once

#include "Types.h"
#include "Style.h"
#include "async/DecodedImage.h"
#include "path/PathData.h"
#include "renderer/GradientRamp.h"
#include "MeshView.h"
#include "renderer/StoreRoundingProbe.h"
#include "renderer/ScatterOptions.h"
#include "renderer/IRendererHistogram.h"
#include <chrono>
#include <cstdint>
#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

// Render statistics for frame debugging
struct RenderStats {
    int drawCalls = 0;
    int drawCallsRegular = 0;
    int drawCallsSDF = 0;
    int drawCallsGradient = 0;
    int drawCallsTextured = 0;
    int totalVertices = 0;
    int totalIndices = 0;
    int verticesRegular = 0;
    int verticesSDF = 0;
    int verticesGradient = 0;
    int verticesTextured = 0;
    int primitiveCount = 0;
    int clipOperations = 0;
    int maxClipDepth = 0;
    float layoutTimeUs = 0;
    float renderTimeUs = 0;
    float fps = 0;
};

// Debug visualization mode flags (can be combined)
enum class DebugMode : uint32_t {
    None = 0,
    ShowBounds = 1 << 0,      // Show element bounds as colored outlines
    ShowDrawOrder = 1 << 1,   // Show draw order numbers
    ShowBatchType = 1 << 2,   // Color-code by batch type (Regular=blue, SDF=green, Gradient=yellow)
    ShowFPS = 1 << 3,         // Show FPS counter overlay
    All = ShowBounds | ShowDrawOrder | ShowBatchType
};

inline DebugMode operator|(DebugMode a, DebugMode b) {
    return static_cast<DebugMode>(static_cast<uint32_t>(a) | static_cast<uint32_t>(b));
}
inline DebugMode operator&(DebugMode a, DebugMode b) {
    return static_cast<DebugMode>(static_cast<uint32_t>(a) & static_cast<uint32_t>(b));
}
inline bool hasFlag(DebugMode mode, DebugMode flag) {
    return (static_cast<uint32_t>(mode) & static_cast<uint32_t>(flag)) != 0;
}

// One wet-mix dab (see BrushStampWet). Bundled into a struct because the wet
// kernel takes every textured-stamp parameter PLUS the carry / deposit terms,
// and a 35-argument signature is where twin drift hides.
struct WetStampParams {
    // Dab geometry. prevX/prevY = the previous dab's centre (the carry
    // source); hasPrev = false on the first dab (no drag, deposit only).
    float x = 0, y = 0;
    float prevX = 0, prevY = 0;
    bool  hasPrev = false;
    float radius = 6.0f;
    float rotation = 0.0f;
    float hardness = 1.0f;       // round: falloff; textured: contrast curve
    // Brush colour (linear RGBA) + per-dab envelope opacity (pressure/flow).
    float r = 0, g = 0, b = 0, a = 1;
    float opacity = 1.0f;
    // Wet terms.
    //   pull:          0..1 user-level Pull (colour take-up of the deposit)
    //   stampStrength: 0..1 per-dab weight of the pickup buffer stamped onto
    //                  the canvas (Canvas normalises by the dab distance)
    //   pickup:        0..1 per-dab refresh of the pickup buffer from the
    //                  canvas (distance-normalised too)
    //   fresh:         0..1 per-dab loading of the buffer with fresh brush
    //                  colour (the paint reservoir; 0 when dry / fully diluted)
    //   deposit:       0..1 fraction of fresh paint laid down (dilution x charge)
    //   blurRadius:    px radius of the soften tap applied under the footprint
    float pull = 0.0f;
    float stampStrength = 0.0f;
    float pickup = 1.0f;
    float fresh = 1.0f;
    float deposit = 1.0f;
    // Stroke-level brush Opacity: the deposit buffer composites at this
    // opacity, so the pickup reads over(deposit x strokeOpacity, base).
    float strokeOpacity = 1.0f;
    float blurRadius = 0.0f;
    // Coverage model (see BrushStamp renderingMode / buildup).
    int   renderingMode = 0;
    float buildup = 0.0f;
    // Shape squash / mirror (textured only).
    float roundness = 1.0f;
    bool  flipX = false, flipY = false;
    // Grain (see BrushStamp).
    float grainDepth = 0.0f;
    float grainScale = 1.0f;
    int   grainMode = 0;
    float grade = 0.0f;
    int   grainApply = 0;
    float grainDetail = 0.5f;
    float grainDepthMin = -1.0f;
    float grainOffsetX = 0.0f, grainOffsetY = 0.0f;
    float grainMovement = 0.0f;
};

// Platform GPU backend (MetalRenderer, D2DRenderer).
// Handles: every void* an op returns is +1 (Metal: bridge-retained MTLTexture;
// Windows: one COM ref on an ID2D1Bitmap1). The caller adopts it, normally via
// TextureRegistry::RegisterTexture, and frees it with ReleaseTexture. Exception:
// CompositeLayers with a dest returns that dest.
// Threading: main thread, except
//   - the eval lane (App's single-worker TaskQueue) calls, concurrently with
//     the main thread, the ops native executors use: ApplyBlur, ApplySharpen,
//     ApplyLevels, ApplyInvert, ApplyThreshold, BlendTextures, ApplyComposite,
//     GenerateNoiseTexture, GenerateGradientTexture, ResizeTexture,
//     ReleaseTexture, Begin/CommitComputeBatch;
//   - Decode* (no GPU work): any thread.
// An op added to the eval lane must be safe there on both backends. Metal: no
// member state (batches are thread_local). Windows: hold D2DCriticalSection
// across shader compile, constant upload and dispatch.
// Nothing orders a main-thread write against an eval-lane read of the same
// texture; the Pipeline's epoch retain prevents use-after-free only.
// The histogram ops are IRendererHistogram's (split out by feature).
class IRenderer : public IRendererHistogram {
public:
    virtual ~IRenderer() = default;

    // Debug visualization
    virtual void SetDebugMode(DebugMode mode) = 0;
    virtual DebugMode GetDebugMode() const = 0;
    virtual void ToggleDebugMode() = 0;  // Cycles through: None -> ShowBounds -> All -> None
    virtual void SetFPS(float fps) = 0;  // Set current FPS for debug display
    virtual void SetFrameTiming(int64_t layoutUs, int64_t renderUs) = 0;  // Set frame timing for profiling
    virtual RenderStats GetRenderStats() const = 0;  // Get render stats from last completed frame

    // Frame lifecycle
    // BeginFrame returns false when the renderer could not start a frame this
    // tick (e.g. device lost and not yet recreatable on Windows, or no drawable
    // available on Metal). The caller (SceneRenderer) MUST skip the element
    // draw walk and EndFrame when it returns false — on immediate-mode backends
    // (D2D) the draw primitives would otherwise dereference a torn-down context.
    virtual bool BeginFrame() = 0;
    virtual void EndFrame() = 0;
    virtual void Resize(int width, int height) = 0;

    // Compute batch (AGR P3.3)
    //
    // Group consecutive GPU compute kernels into one command submission.
    // BeginComputeBatch opens a per-thread shared command buffer; Apply*/
    // Generate* methods append to it instead of committing immediately.
    // CommitComputeBatch commits+waits once at the batch end (chain
    // boundary), eliminating per-kernel CPU<->GPU round-trips.
    //
    // Contract: only one batch is open per thread at a time. The eval lane
    // opens them; the main thread does too when Pipeline::ExecuteSlice runs
    // there (no-lane fallback, the test executeSlice binding). Metal's
    // ReadTextureData does not commit an open batch; BeginReadback falls back.
    // D2DRenderer (Windows) keeps the default no-ops until D3D command-list
    // batching lands (#305 item 3.3).
    virtual void BeginComputeBatch() {}
    virtual void CommitComputeBatch() {}

    // Device pixels per logical pixel. Mac retina = 2.0, 4K Windows @ 200% = 2.0,
    // 1080p Windows @ 100% = 1.0. May change at runtime on monitor move.
    virtual float GetDevicePixelRatio() const = 0;

    // Primitives
    virtual void FillRect(const Rect& rect, const Color& color) = 0;
    virtual void FillRoundedRect(const Rect& rect, float radius, const Color& color) = 0;
    virtual void StrokeRect(const Rect& rect, float strokeWidth, const Color& color) = 0;
    virtual void StrokeRoundedRect(const Rect& rect, float radius, float strokeWidth, const Color& color) = 0;

    // Per-corner border radius overloads. Each corner clamps to half the
    // rect's smaller side on its own (the CSS pill rule, #487).
    virtual void FillRoundedRect(const Rect& rect, const CornerRadii& radii, const Color& color) = 0;
    virtual void StrokeRoundedRect(const Rect& rect, const CornerRadii& radii, float strokeWidth, const Color& color) = 0;

    // Shadows and effects
    virtual void FillRoundedRectShadow(const Rect& rect, float radius, const BoxShadow& shadow) = 0;
    virtual void FillRoundedRectGlow(const Rect& rect, float radius, const Glow& glow) = 0;

    // Gradients
    virtual void FillRoundedRectLinearGradient(const Rect& rect, float radius, const LinearGradient& gradient) = 0;
    virtual void FillRoundedRectRadialGradient(const Rect& rect, float radius, const RadialGradient& gradient) = 0;

    // Per-corner gradient overloads, clamped as above.
    virtual void FillRoundedRectLinearGradient(const Rect& rect, const CornerRadii& radii, const LinearGradient& gradient) = 0;
    virtual void FillRoundedRectRadialGradient(const Rect& rect, const CornerRadii& radii, const RadialGradient& gradient) = 0;

    // A two-colour checker over `rect` (#1274), drawn with no texture: cells
    // `cellWidth` x `cellHeight` in the rect's own units, the light cell at
    // its top-left corner, the last row and column cut by the rect. A pixel
    // takes the cell its centre falls in, as nearest sampling of a checker
    // texture spanning the rect would. Under the current transform and
    // opacity, like the other fills.
    virtual void FillCheckerRect(const Rect& rect, float cellWidth, float cellHeight,
                                 const Color& light, const Color& dark) = 0;

    // Clipping
    virtual void PushClip(const Rect& rect) = 0;
    virtual void PopClip() = 0;

    // Rounded corner clipping (stencil-based)
    // Use this when you need to clip children to a rounded rect shape
    virtual void PushRoundedClip(const Rect& rect, float cornerRadius) = 0;
    virtual void PopRoundedClip() = 0;

    // Transformations
    // elementRect: the element's layout rect in world coordinates (used for transform origin)
    virtual void PushTransform(const Transform2D& transform, const Rect& elementRect) = 0;
    virtual void PopTransform() = 0;

    // Culling query (#679). True only when `localRect` (in the current element
    // space) cannot put a pixel on the current target: after the current
    // transform it lies wholly outside the target's extent and the active
    // rectangular clip. Answered per call from live state, so a caller that
    // skips its draw on `true` draws again on the first frame it is visible.
    // Conservative by contract - a false negative only costs draw work, a
    // false positive loses pixels.
    virtual bool IsRectOutsideDrawArea(const Rect& localRect) const = 0;

    // Opacity
    virtual void PushOpacity(float opacity) = 0;
    virtual void PopOpacity() = 0;
    virtual float GetCurrentOpacity() const = 0;

    // Compositing layer (group opacity, blur, backdrop blur, layer mask).
    // Renders the subtree to an offscreen texture at full opacity, then
    // composites it back at the group opacity.
    //
    // ONE STRUCT, not a parameter list: this already carried eight parameters,
    // six of them defaulted, and it is the natural home for anything that acts
    // on a whole subtree. A layer blend mode (the standing "no blend modes on
    // UI elements" gap), a geometric mask source, or a colour-space hint all
    // slot in here later without touching a signature or a call site.
    // Design record: docs/archive/design/ui-layer-masks-design.md.
    struct CompositingLayerSpec {
        // Group opacity applied when the layer composites back.
        float opacity = 1.0f;
        // Layout rect expanded for effects (shadow/glow/blur), local coords.
        Rect bounds;
        // Gaussian blur applied to the composited content (0 = none).
        float blurRadius = 0.0f;
        // Gaussian blur applied to the backdrop behind the element (0 = none).
        float backdropBlurRadius = 0.0f;
        // The element's visual rect + corner radii, for backdrop-blur clipping.
        Rect elementRect;
        CornerRadii cornerRadii;
        // When true the blurred backdrop is captured once and cached; cacheKey
        // identifies the element for the lookup.
        bool backdropBlurFrozen = false;
        const void* cacheKey = nullptr;
        // Layer mask (#638): a PREMULTIPLIED COVERAGE texture, rgb = a =
        // coverage, which scales the layer's alpha before it composites back.
        // That one representation is read natively by both backends with no
        // conversion: the Metal / D3D11 mask kernel computes lum(rgb/a) * a =
        // coverage, and D2D's layer opacityBrush uses the brush's ALPHA, which
        // is coverage. Built by the same JS function the Frame raster's mask
        // compositing uses, so the board and the raster cannot drift.
        // The texture covers `bounds` EXACTLY - which, for a masked layer, is
        // the element's layout rect: a masked layer takes neither the effect
        // expansion nor the anti-aliasing padding an unmasked one does, so the
        // coverage maps 1:1 onto the geometry instead of being stretched by
        // whatever a child's shadow happened to add.
        //
        // There is deliberately no `inverted` flag here. Inversion is a
        // property of the COVERAGE and the caller already builds it that way
        // (it is how per-mask `inv` is resolved); a second inversion path at
        // the layer would be one D2D cannot honour - a brush cannot be
        // inverted without an effect - and an asymmetric capability is how
        // parity bugs start.
        void* maskTexture = nullptr;
        // Blend mode (#642): how the layer composites against the backdrop it
        // sits on, as a `BlendTextures` code (0 = normal / source-over).
        //
        // Deliberately the SAME numbering `BlendTextures` takes, because that
        // is what both backends run: the backdrop under `bounds` is captured at
        // push (the machinery backdrop-blur already needed), the resolved layer
        // is blended onto it with the existing kernel at pop, and the result
        // REPLACES that region. Neither backend gets a second implementation of
        // the blend maths, which is what the kernel-parity harness exists to
        // prevent - and it is why this is a code rather than a mode enum of its
        // own. A non-zero value forces a compositing layer.
        int blendMode = 0;
    };

    virtual void PushCompositingLayer(const CompositingLayerSpec& spec) = 0;
    virtual void PopCompositingLayer() = 0;

    // Retained layers (#1116): a picture of a subtree's pixels the renderer
    // keeps across frames, in the frame's own target (no second multisampled
    // target). CaptureRetainedLayer copies what the frame holds now under
    // `rect` (logical, in the current transform) into the picture for `key`;
    // DrawRetainedLayer draws that picture back at `rect`, false when it has
    // none of this frame's size (the caller then draws the subtree). Both
    // refuse (false) wherever a copy would not land on the same pixels: inside
    // a compositing layer, under an opacity or a transform that is not a
    // translation. A picture no frame drew for a while is released.
    virtual bool CaptureRetainedLayer(uint64_t key, const Rect& rect) { (void)key; (void)rect; return false; }
    virtual bool DrawRetainedLayer(uint64_t key, const Rect& rect) { (void)key; (void)rect; return false; }
    // Drop the picture for `key`: its element went away.
    virtual void ReleaseRetainedLayer(uint64_t key) { (void)key; }
    // Test-only: live pictures and the bytes they hold.
    virtual size_t GetRetainedLayerBytes() const { return 0; }
    virtual void InvalidateFrozenBackdrop(const void* cacheKey) = 0;;
    // Test-injection: number of live frozen-backdrop cache entries.
    virtual size_t GetFrozenBackdropCacheSize() const = 0;
    // Test-injection: the logical size of the framebuffer the window draws
    // into (Windows: the swap chain's back buffer; Mac: the drawable), the
    // extent IsRectOutsideDrawArea culls against outside a layer. It can lag
    // the window when a resize is refused (#983); the suite-globals window
    // check reads it (#1074).
    virtual Size GetFramebufferSize() const = 0;
    // Test-injection: the frame-latency throttle (Windows: the swap chain's
    // waitable, D2DRenderer::FrameSlotHeld). The invariant is one successful
    // wait per Present. waits: successful waits; unpairedWaits: waits begun
    // while an earlier successful wait still had no Present (its count is
    // spent and nothing gives it back); presents: swap-chain Presents. All
    // zero on a platform with no such throttle (Metal).
    struct FrameSlotStats { uint64_t waits = 0; uint64_t unpairedWaits = 0; uint64_t presents = 0; };
    virtual FrameSlotStats GetFrameSlotStats() const { return {}; }

    // Text (coordinates for text drawing)
    virtual void DrawTexturedQuad(const Rect& rect, void* texture, const Color& tint = Color::White(), bool luminanceAsAlpha = false, TextureFilter filter = TextureFilter::Default) = 0;

    // Image loading - returns platform texture handle (MTLTexture* on Apple, etc.)
    // Returns nullptr on failure. Caller is responsible for releasing the texture.
    virtual void* LoadImageFromFile(const std::string& path) = 0;
    virtual void* LoadImageFromData(const uint8_t* data, size_t length) = 0;
    virtual void ReleaseTexture(void* texture) = 0;
    virtual Size GetTextureSize(void* texture) = 0;

    // Thread-safe: decode image file to raw RGBA pixels (no GPU calls)
    virtual DecodedImage DecodeImageFromFile(const std::string& path) = 0;
    virtual DecodedImage DecodeImageFromData(const uint8_t* data, size_t length) = 0;
    // Thread-safe: an image file's pixel size from its header, no pixel
    // decode (a drop sizes its node with it, #1084). The size the two
    // decodes above give the same file; false when it is not an image.
    virtual bool ProbeImageSize(const std::string& path, int& width, int& height) = 0;
    // Thread-safe: a picture file's pixels exactly as it stores them, for a
    // script's pixels({ file }) (renderer/StraightDecode.h): straight RGBA in
    // the file's own colour space (no conversion; grey and a palette
    // expanded to RGBA), 8 or 16 bits a channel as stored, the orientation
    // tag and the profile beside them. False, with `failure` set, for a file
    // that is not a picture, a CMYK or Lab one, a float one, or one past
    // `maxSide` a side (TooBig: its size from the header, no pixels decoded).
    virtual bool DecodeStoredImage(const std::string& path, int maxSide, StoredImage& out) = 0;
    // The two decodes deliver the byte order UploadTexture takes, premultiplied:
    // RGBA, except where this says BGRA (D2D decodes straight to PBGRA).
    virtual bool DecodesToBGRA() const { return false; }

    // Decode a MULTI-FRAME image (animated GIF / WebP / APNG) into per-frame
    // RGBA pixels + per-frame display delays. Returns at most `maxFrames`
    // frames; an empty vector when the data is not decodable as an image.
    // A single-frame image legitimately yields one frame — callers decide
    // whether that means "not animated". Apple: ImageIO (all three formats
    // through one API). Windows: WIC (#518), GIF composited per its disposal
    // methods; WIC reads one frame of an APNG or animated WebP, which callers
    // treat as a still.
    virtual std::vector<AnimatedImageFrame> DecodeAnimatedImageFrames(
        const uint8_t* data, size_t length, int maxFrames) = 0;

    // Main-thread only: upload raw pixels to GPU texture
    // Returns platform texture handle or nullptr on failure
    virtual void* UploadTexture(const DecodedImage& image) = 0;

    // Path rendering (arbitrary triangles)
    // vertices: array of {x, y} pairs in screen coordinates
    // indices: triangle indices into vertex array
    // color: fill color for all triangles
    // offsetX, offsetY: offset to add to all vertex positions
    virtual void DrawTriangles(const float* vertices, size_t vertexCount,
                               const uint32_t* indices, size_t indexCount,
                               const Color& color, float offsetX = 0, float offsetY = 0) = 0;

    // Path rendering with per-vertex alpha (for edge feathering).
    //
    // CONTRACT: implementations MUST interpolate `alphas` per-vertex via the
    // rasterizer (or equivalent). The tessellator (`PathTessellator.cpp`)
    // emits a 1-pixel fringe of `alpha=0` vertices around every silhouette
    // and relies on this interpolation for edge anti-aliasing. Single-value
    // approximations (e.g. averaging alpha across each triangle) ship as
    // aliased silhouettes: that is why Windows left
    // D2D's `FillMesh` and goes direct-to-D3D11.
    //
    // vertices: array of {x, y} pairs in screen coordinates
    // alphas: per-vertex alpha (0..1) to interpolate across the triangle
    // color: RGB of the fill (final alpha = alphas[i] * color.a * opacity)
    virtual void DrawTrianglesWithAlpha(const float* vertices, const float* alphas, size_t vertexCount,
                                        const uint32_t* indices, size_t indexCount,
                                        const Color& color, float offsetX = 0, float offsetY = 0) = 0;

    // Screenshot and pixel reading (for testing)
    // CaptureScreenshot: saves current framebuffer to PNG file at path
    // Returns true on success, false on failure
    virtual bool CaptureScreenshot(const std::string& path) = 0;

    // ReadPixel: reads the color at (x, y) in logical coordinates
    // rgba: output array of 4 uint8_t values (R, G, B, A)
    // Returns true on success, false on failure (e.g., out of bounds)
    virtual bool ReadPixel(int x, int y, uint8_t* rgba) = 0;

    // ReadDevicePixel: the same read at a PHYSICAL framebuffer pixel. ReadPixel
    // takes whole logical points, so on a 2x display it sees one device pixel
    // in four and cannot resolve a 1-point offset (a glyph 2 pt low in a key
    // pill measured "balanced" through it). Pair with GetDevicePixelRatio().
    virtual bool ReadDevicePixel(int px, int py, uint8_t* rgba) = 0;

    // Request readback blit on next EndFrame (for readPixel/captureScreenshot).
    // Marks the next frame as the one ReadbackFrame returns.
    virtual void RequestReadback() = 0;

    // ReadbackFrame: the whole last read-back frame (the one a RequestReadback
    // was honoured for), BGRA8 rows, tightly packed, physical pixels. The
    // stale-frame check (#760) compares two of them. False when no frame has
    // been read back yet.
    virtual bool ReadbackFrame(std::vector<uint8_t>& bgra, int& width, int& height) = 0;

    // CaptureNextFrame: the next frame is also copied, on the GPU, into
    // `pixelBuffer` (the platform's encoder buffer: a CVPixelBufferRef on the
    // Mac, BGRA8, IOSurface-backed and Metal-compatible), with no wait and no
    // CPU copy: a headless export's frames go to the encoder this way
    // (record/OffscreenTakeVideo.h). `done` runs once, on any thread, when
    // the copy is complete (ok, the frame's width and height in pixels) or
    // could not be made (not ok); a frame that ends without drawing answers
    // it not ok. One at a time. False where the renderer has none (the
    // caller reads the frame back instead).
    using FrameCaptureDone = std::function<void(bool ok, int width, int height)>;
    virtual bool CaptureNextFrame(void* pixelBuffer, FrameCaptureDone done) {
        (void)pixelBuffer;
        (void)done;
        return false;
    }
    // A capture armed by CaptureNextFrame that no frame took: answered not
    // ok now. True when there was one.
    virtual bool DropFrameCapture() { return false; }

    // SetExactRendering: while on, two draws of the same scene must give the
    // same pixels, which the stale-frame check (#760) relies on. Hardware MSAA
    // is not bit-stable on identical input (Apple Silicon 4x and an RTX 3080
    // 8x both flip a few edge samples about once in 150-600 frames), so Metal
    // renders single-sample while this is on. App switches it with the check,
    // between frames. Default no-op: D2D draws no MSAA anywhere (its mesh path
    // is single-sample since 37f055bc).
    virtual void SetExactRendering(bool on) { (void)on; }

    // Samples a pixel in the last frame drawn: 1 while exact. A renderer
    // without MSAA is always 1.
    virtual int FrameSampleCount() const { return 1; }

    // Read entire GPU texture to CPU buffer as RGBA8.
    // pixelData must be pre-allocated to width*height*4 bytes.
    // Returns true on success, false on failure.
    virtual bool ReadTextureData(void* texture, int width, int height, uint8_t* pixelData) = 0;
    // The texture's texels as floats, 4 per texel in RGBA order: a 16F or 32F
    // texture exactly (ReadTextureData rounds those to 8 bits), an 8-bit one
    // as byte / 255. For a verify read of a float intermediate (the Shader
    // node's RGBA16F history). false for any other format.
    virtual bool ReadTextureDataFloat(void* texture, int width, int height, float* out) = 0;

    // Async readback (#766)
    // ReadTextureData waits for the GPU to finish EVERYTHING already queued:
    // on the frame after a stroke commit at 4096^2 that wait measured
    // 21-37 ms on Windows. These queue the copy instead, and the caller
    // collects it on a later frame. Main thread only; only a Ready view's
    // memory may be read from another thread.
    enum class ReadbackFormat : uint8_t { RGBA8, BGRA8 };
    // Pending, Ready, Failed: declared beside the histogram ops' tickets.
    using ReadbackState = magerie::ReadbackState;
    struct ReadbackView {
        // Owns the staging memory: `data` stays valid, readable from any
        // thread, for as long as any copy of `owner` lives. Dropping the
        // last copy returns the memory to the renderer's pool (thread-safe).
        std::shared_ptr<const void> owner;
        const uint8_t* data = nullptr;   // row 0 first
        size_t rowBytes = 0;
        int width = 0, height = 0;
        ReadbackFormat format = ReadbackFormat::RGBA8;
    };
    // Queue a copy of the whole texture behind all GPU work already
    // submitted, so later writes cannot change what it reads. Returns a
    // ticket, or 0 when this renderer cannot (no support, a non-8-bit
    // format, allocation failed): the caller then reads synchronously.
    virtual uint64_t BeginReadback(void* texture, int width, int height) = 0;
    // Never blocks. Ready or Failed consumes the ticket; Ready fills `out`.
    virtual ReadbackState PollReadback(uint64_t ticket, ReadbackView& out) = 0;
    // Blocks until the copy lands, then behaves as PollReadback. For the
    // flush boundaries (save, Stop, a frame count), never the frame path.
    virtual ReadbackState WaitReadback(uint64_t ticket, ReadbackView& out) = 0;
    // Abandon a ticket that has not been consumed. Safe while the copy is
    // still on the GPU: its memory is not reused before the GPU is done.
    virtual void CancelReadback(uint64_t ticket) = 0;

    // ReadNextFrame: the next frame's pixels inside a rect (physical pixels,
    // cut to the frame), copied on the GPU behind its drawing, with no wait.
    // `done` runs once, on any thread, when they have landed: the view is
    // the cut rect, BGRA8, `data` null when nothing could be read. One at a
    // time. False where the renderer has none (the caller asks for
    // RequestReadback and reads the frame back instead).
    using FrameReadDone = std::function<void(ReadbackView)>;
    virtual bool ReadNextFrame(int x, int y, int width, int height, FrameReadDone done) {
        (void)x; (void)y; (void)width; (void)height; (void)done;
        return false;
    }
    // A read armed by ReadNextFrame that no frame took: answered empty now.
    virtual void DropFrameRead() {}

    // Export a GPU texture to an image file on disk.
    // format: "png", "jpeg", "tiff", "webp", or "exr".
    // quality: 0-100 (only used for lossy formats: jpeg, webp).
    // straight: the texture's RGB is already straight (the Image Exporter's
    // Alpha pack, nodes/io/export/alphaPack.ts), so it is written as it is,
    // colour kept at alpha 0. False: premultiplied, divided by alpha on the way
    // out (in float for a float texture, StraightAlpha.h).
    // Returns true on success, false on failure.
    //
    // Implementation status: macOS (MetalRenderer) supports all five formats.
    // Windows (D2DRenderer) overrides this too and supports four: png/jpeg/tiff
    // via WIC plus webp via libwebp; exr returns false (not yet supported).
    virtual bool ExportTextureToFile(void* texture, int width, int height,
                                     const std::string& path, const std::string& format,
                                     int quality, bool straight) = 0;

    // Procedural texture generation (GPU compute)
    // NoiseType: 0=perlin, 1=simplex, 2=voronoi, 3=white
    // scale = X-axis frequency; scaleY = Y-axis frequency. When scaleY == scale
    // the noise is isotropic (original behaviour). Anisotropic settings
    // (scaleY >> scale or vice versa) produce stretched-along-one-axis content
    // for wood grain, grass blades, sand ripples, snow streaks.
    // voronoiMode (Voronoi only): 0=F1 (distance to nearest cell point;
    // original behaviour), 1=F2 (distance to second-nearest), 2=F2-F1
    // (difference; black at cell boundaries, brightest at cell centres --
    // the "cracks" pattern for ice / concrete crack masks), 3=Cell (#588: the
    // nearest cell's own random value, so the output is flat facets rather
    // than a distance field -- scales, tiles, crystal shards). Ignored for
    // non-voronoi types.
    // Returns texture handle (same as LoadImageFromFile) or nullptr on failure
    virtual void* GenerateNoiseTexture(int width, int height, int noiseType,
                                       float scale, float scaleY, int seed, int octaves, float persistence,
                                       float offsetX = 0.0f, float offsetY = 0.0f,
                                       int voronoiMode = 0,
                                       // #588: fBm frequency multiplier per octave (was
                                       // hardcoded 2.0), domain-warp strength (0 = off),
                                       // and per-octave shaping (0 standard, 1 ridged,
                                       // 2 billow). Defaulted so every existing caller
                                       // keeps its exact behaviour.
                                       float lacunarity = 2.0f, float warp = 0.0f,
                                       int fractal = 0,
                                       // Seamless output: every octave's lattice
                                       // wraps at the output edge (frequencies snap
                                       // to whole cells). Simplex tiles on the
                                       // Perlin lattice. Default off = byte-identical
                                       // to before.
                                       bool tile = false,
                                       // RGBA32F output instead of RGBA8: a generator's
                                       // Bit Depth 32 (docs/design/height-precision.md).
                                       // Same values without the 8-bit rounding.
                                       bool float32 = false) = 0;

    // Gradient texture generation (GPU compute)
    // GradientType: 0=linear, 1=radial, 2=angular
    // angle: rotation angle in radians (for linear gradient direction)
    // centerX, centerY: center position (0-1 range) for radial/angular gradients
    // Returns texture handle or nullptr on failure
    // Multi-stop gradient (#575). `stops` is a flat [pos, r, g, b, a] x
    // stopCount array, straight (un-premultiplied) colours, positions sorted in
    // 0..1. Up to 16 stops (excess ignored). Replaces the old start/end pair.
    // `geometry` (#125): null keeps the normalized ramp above; a Canvas 2D
    // gradient passes its points and circles in user space with the canvas
    // transform, and angle / centerX / centerY are then unused.
    virtual void* GenerateGradientTexture(int width, int height, int gradientType,
                                          float angle, float centerX, float centerY,
                                          const float* stops, int stopCount,
                                          const GradientGeometry* geometry,
                                          // RGBA32F output (Bit Depth 32), as GenerateNoiseTexture.
                                          bool float32 = false) = 0;

    // Checkerboard texture generation (GPU compute)
    // Produces a tiled checkerboard pattern at the given resolution.
    // cellSize: size of each checker cell in pixels
    // Returns texture handle or nullptr on failure
    virtual void* GenerateCheckerboardTexture(int width, int height, int cellSize,
                                              const Color& lightColor, const Color& darkColor) = 0;

    // Blend two textures together (GPU compute)
    // BlendMode: 0=normal, 1=multiply, 2=screen, 3=overlay, 4=add, 5=subtract,
    //   6=erase, 7=softLight, 8=hardLight, 9=colorDodge, 10=colorBurn,
    //   11=darken, 12=lighten, 13=difference, 14=exclusion,
    //   15=hue, 16=saturation, 17=color, 18=luminosity,
    //   19=vividLight, 20=linearLight, 21=pinLight, 22=linearBurn
    // opacity: opacity of the top texture (0-1)
    // Returns new texture handle or nullptr on failure
    virtual void* BlendTextures(void* baseTexture, void* topTexture, int blendMode, float opacity) = 0;

    // Blend two textures with an alpha mask (GPU compute)
    // maskMode: 0 = clip (preserve base where mask is 0, blend where mask is 1)
    //           1 = alphaLock (blend colors normally but lock output alpha to mask alpha)
    //           2 = clip by the mask's luma, not its alpha (the Blend node's Mask:
    //               a grey height or falloff weighs by its brightness)
    // maskTexture must be the same resolution as base/top.
    // Returns new texture handle or nullptr on failure.
    virtual void* BlendTexturesMasked(void* baseTexture, void* topTexture, void* maskTexture,
                                       int blendMode, float opacity, int maskMode = 0) = 0;

    // BlendTexturesMasked over one rect of destTexture, in place (#452): dest is
    // the base and the output; top and mask are rect-sized, their (0,0) at
    // (regionX, regionY). Each pixel is BlendTexturesMasked's pixel there, so
    // a composite whose mask is empty outside the rect writes the same bytes
    // without a whole-texture pass or a new texture. False when the renderer
    // can't (no kernel, a dest it can't write in place, mismatched sizes, a
    // rect outside dest): the caller takes BlendTexturesMasked.
    virtual bool BlendTexturesMaskedRegion(void* destTexture, void* topTexture, void* maskTexture,
                                           int blendMode, float opacity, int maskMode,
                                           int regionX, int regionY) = 0;

    // Blend two textures into a dest texture, updating only the specified region (GPU compute, in-place)
    // Same blend modes as BlendTextures. Only processes pixels within (regionX, regionY, regionW, regionH).
    // destTexture is modified in-place (not a new allocation).
    virtual void BlendTexturesRegion(void* destTexture, void* baseTexture, void* topTexture,
                                      int blendMode, float opacity,
                                      int regionX, int regionY, int regionW, int regionH) = 0;

    // Layer Compositor (GPU compute)
    //
    // Per-layer input for CompositeLayers. Layer entries are bottom-to-top.
    // texture     — pre-multiplied RGBA8 input
    // opacity     — 0..1 multiplier applied to the layer
    // blendMode   — same numeric codes as BlendTextures (0=Normal..22=LinearBurn; 6=Erase)
    // clippingMask — when true, the layer's contribution is masked by
    //                the alpha of layers[clipBaseIdx]
    // clipBaseIdx — index into the layers array, -1 if not a clip
    struct LayerCompositeInput {
        void* texture;
        float opacity;
        int   blendMode;
        bool  clippingMask;
        int   clipBaseIdx;
    };

    // Optional region constraint for CompositeLayers (#215). When passed,
    // the compositor writes only the pixels inside this region into
    // destTexture; pixels outside retain their prior value. Used by the
    // live-paint Dab path to refresh only the dab footprint instead of
    // the full canvas. The region's coords are in destTexture's pixel
    // space; the renderer clamps to canvas bounds.
    struct CompositeRegion {
        int x;
        int y;
        int w;
        int h;
    };

    // Composite a stack of layers into a single output texture in one pass.
    // Replaces the JS-side N-call blendTextures loop with one dispatch.
    //
    // destTexture (optional, default nullptr):
    //   • nullptr → allocate a fresh output texture; caller owns the release.
    //   • non-null → write into this texture in place; the returned pointer
    //                equals destTexture. Used by the native paint live-
    //                preview path (#199 step 5) to update its cached
    //                compositeTextureId without an extra alloc + blit.
    //
    // region (optional, default nullptr) — #215:
    //   • nullptr → composite the full canvas (rect [0,0,width,height]).
    //   • non-null → composite only pixels inside the region; pixels
    //                outside the region in destTexture are left untouched.
    //                Requires destTexture (in-place mode). Region is
    //                clamped to canvas bounds; out-of-range / zero-size
    //                regions are a no-op.
    //
    // nullptr on failure: missing texture, size mismatch, region without
    // destTexture, a clip base in another batch. Any count: both backends
    // chunk above the kernel's 16 (#199 step 7).
    //
    // Default returns nullptr (safe no-op); overridden on both Metal and
    // Windows (D2DRenderer, HLSL twin of the Metal kernel, #203).
    virtual void* CompositeLayers(const LayerCompositeInput* layers, int layerCount,
                                  int width, int height,
                                  void* destTexture = nullptr,
                                  const CompositeRegion* region = nullptr) = 0;

    // Region Blit Operations (GPU compute, in-place on destTexture)
    //
    // Used by the lasso V-key pixel translation (Phase 5) to copy lifted
    // pixels back into destination layers. Unlike BlendTexturesRegion (which
    // requires base/top to match dest dimensions), these primitives accept
    // independent src and dst rects, so a small piece can be blit into a
    // larger canvas at any offset.
    //
    // All three are in-place ops on destTexture (returns void). srcTexture
    // can be a different size than destTexture. blendMode + opacity follow
    // the same conventions as the existing blend ops.

    // Copy a (w × h) rect from srcTexture at (srcX, srcY) into destTexture
    // at (dstX, dstY), blended with the given mode/opacity.
    virtual void BlitTexture(void* destTexture, void* srcTexture,
                              int dstX, int dstY, int srcX, int srcY,
                              int w, int h,
                              int blendMode, float opacity) = 0;

    // Many rect blits from one source into one destination, same mode and
    // opacity (#766: the tiles of a history snapshot). Each rect has exactly
    // BlitTexture's semantics and they apply in order. This default loops
    // BlitTexture, which is correct everywhere; a backend overrides it to
    // encode the rects in one submission (Metal: one command buffer, where a
    // sweep's ~70 tiles cost ~70 separate ones otherwise).
    struct BlitRect { int dstX = 0, dstY = 0, srcX = 0, srcY = 0, w = 0, h = 0; };
    virtual void BlitTextureRects(void* destTexture, void* srcTexture,
                                  const BlitRect* rects, int count,
                                  int blendMode, float opacity) {
        for (int i = 0; i < count; i++) {
            const BlitRect& r = rects[i];
            BlitTexture(destTexture, srcTexture, r.dstX, r.dstY, r.srcX, r.srcY,
                        r.w, r.h, blendMode, opacity);
        }
    }

    // Like BlitTexture but pre-multiplies the source's alpha by the mask
    // texture sampled at the matching SRC coords (maskTexture and srcTexture
    // share the same coordinate space). Used by the lift step to extract
    // (source × per-node-mask) into a new texture.
    virtual void BlitTextureMasked(void* destTexture, void* srcTexture, void* maskTexture,
                                    int dstX, int dstY, int srcX, int srcY,
                                    int w, int h,
                                    int blendMode, float opacity) = 0;

    // Render the entire srcTexture into the (dstW × dstH) rect at
    // (dstX, dstY) on destTexture, with per-axis scale and rotation
    // applied around the dst rect's centre. scaleX=scaleY=1 + rotation=0
    // → axis-aligned rect-to-rect blit. Per-axis scale (scaleX != scaleY)
    // produces a non-uniformly-stretched output — used by the lasso
    // Transform commit when the user drags a corner non-uniformly.
    virtual void BlitTextureAffine(void* destTexture, void* srcTexture,
                                    int dstX, int dstY, int dstW, int dstH,
                                    float scaleX, float scaleY, float rotation,
                                    int blendMode, float opacity) = 0;
    // The same blit with each dst pixel scaled by clipTexture (dest-sized, read
    // as applyMask reads a mask) in the kernel, so a clipped Canvas 2D fillRect
    // is one call with no 8-bit store between stage, mask and blend (#1078).
    // False when it did not run (a clip of another size, no compute path).
    virtual bool BlitTextureAffineClipped(void* destTexture, void* srcTexture, void* clipTexture,
                                          int dstX, int dstY, int dstW, int dstH,
                                          float scaleX, float scaleY, float rotation,
                                          int blendMode, float opacity) = 0;

    // Replay a recorded Canvas2D display list into targetTexture in a single
    // pass (no per-primitive intermediate textures, no readback). `ops` is a
    // flat [opcode, ...args] stream of `opCount` doubles (format:
    // js/src/canvas2d/commandList.ts); `srcTextures` are the DRAW_IMAGE
    // sources indexed by the opcode's ref index. `pixelRatio` is applied as a
    // base transform so the recipe records in user space. Windows -> Direct2D;
    // macOS -> CoreGraphics (CGBitmapContext replay -> texture upload, #348
    // phase 6). Both backends are parity-tested; macOS production still
    // defaults to the per-primitive lowering (faster on Metal), so the Metal
    // path is exercised by tests + the opt-in recorder flag rather than by
    // default. See js/src/nodes/generators/renderer2d/definition.ts.
    virtual void DrawCanvas2D(void* targetTexture, int width, int height,
                              float pixelRatio,
                              const double* ops, size_t opCount,
                              void* const* srcTextures, size_t srcCount) = 0;

    // Create a GPU texture from raw single-channel alpha bytes. The bytes
    // are interpreted as the alpha channel; RGB is set to (0, 0, 0).
    // Returns a new texture handle of dimensions (width × height) or
    // nullptr on failure. Used by the lasso pipeline to upload per-node
    // selection masks (Uint8Array) for use as GPU mask textures.
    // Create a premultiplied RGBA8 texture from a raw byte buffer
    // (width*height*4 bytes, row-major). Used by N6 persistence to
    // restore canvas layer pixels from `.mage` BlobStore records
    // without going through PNG decode. Returns nullptr on failure.
    virtual void* CreateTextureFromRGBABytes(const uint8_t* rgbaBytes,
                                              int width, int height) = 0;

    // As CreateTextureFromRGBABytes, from floats: an RGBA32F texture
    // (width*height*4 floats, row-major, stored as given). For data a byte
    // cannot hold: a baked Position map in metres. Null where unsupported.
    virtual void* CreateTextureFromRGBAFloats(const float* /*rgba*/, int /*width*/, int /*height*/) { return nullptr; }

    // One vector path for RenderVectorPathsToTexture: geometry in user units,
    // the full PathStyle (fill colour + rule, stroke colour/width/cap/join/
    // dash, opacity), and a 2x3 affine [a b c d e f] applied to the geometry
    // before the raster's uniform `scale`.
    struct VectorRasterPath {
        PathData path;
        PathStyle style;
        float transform[6] = {1.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f};
        // Gradient paints (#639 phase A2). A ramp with stops REPLACES the
        // matching solid colour in `style`, which keeps the flattened colour so
        // a caller that only reads the solid still draws something sensible.
        //
        // Both ramps span `paintBounds` - the path's own bounding box in its
        // LOCAL units, before `transform` - so a gradient rides the shape
        // through a move, a scale and a rotation exactly like the geometry.
        // The bounds come from the CALLER because the board computes the same
        // box for the mask it draws its own gradient through, and the two
        // surfaces agreeing is the whole point; x, y, width, height, with a
        // non-positive extent meaning "ask the path".
        GradientRamp fillGradient;
        GradientRamp strokeGradient;
        float paintBounds[4] = {0.0f, 0.0f, 0.0f, 0.0f};
    };

    // Rasterize `paths` in order into a STANDALONE premultiplied RGBA texture
    // (transparent background), `width` x `height` pixels, `scale` pixels per
    // user unit. Anti-aliased, honours even-odd fills (holes), caps, joins and
    // dashes: the Frame node's image output goes through here so a compound
    // path from an SVG import keeps its counters and a 300-member frame is one
    // call, not 300 CPU mask round trips (#619). Backs
    // magerie.gpu.renderVectorPathsToTexture. Returns a +1 retained texture
    // (caller registers it) or nullptr.
    //
    // Default nullptr so a platform without an implementation compiles and the
    // Frame node falls back to its canvas2d route. Mac: CoreGraphics into a
    // bitmap (the CoreTextEngine::RenderToTexture pattern). Windows: Direct2D
    // geometry into a WIC target - #625.
    virtual void* RenderVectorPathsToTexture(const std::vector<VectorRasterPath>& paths,
                                             int width, int height, float scale) = 0;

    // Draw a mesh view (MeshView.h, the spec both backends follow)
    // into a STANDALONE premultiplied RGBA8 texture of spec.width x
    // spec.height: the Mesh node's preview and, later, the 3D editor's
    // viewport. Its own pass with its own depth target, never the frame's
    // encoder. Returns a +1 retained texture (caller registers it) or nullptr.
    //
    // Metal: MetalRenderer+Mesh.mm; D3D11: D2DRenderer+Mesh.cpp. Default
    // nullptr: a backend without the pass, and the Mesh node shows its
    // placeholder card.
    virtual void* RenderMeshView(const MeshDrawList& list, const MeshViewSpec& spec) {
        (void)list;
        (void)spec;
        return nullptr;
    }
    // The same pass drawn into `reuse` (a texture this call returned before)
    // when it has the spec's size, else into a new texture: the 3D editor's
    // viewport, which renders on every camera move. Returns `reuse` itself
    // when drawn into it (still owned by the caller, no new retain), else a
    // +1 texture, and the caller releases `reuse`. The default draws a new
    // one each time.
    virtual void* RenderMeshViewReusing(const MeshDrawList& list, const MeshViewSpec& spec, void* reuse) {
        (void)reuse;
        return RenderMeshView(list, spec);
    }

    // A source's surface kept on the GPU (MeshView.h, MeshSurfaceDraw): the
    // list's surface corners, triangles, its slot ranges and, when present,
    // uvs, uploaded once. Its overlay members are ignored. Returns an opaque handle the
    // caller frees with ReleaseMeshSurface, or nullptr (an empty surface, or
    // a backend without the pass).
    virtual void* CreateMeshSurface(const MeshDrawList& list) {
        (void)list;
        return nullptr;
    }
    virtual void ReleaseMeshSurface(void* surface) { (void)surface; }
    // The mesh view pass with its surfaces taken from `draws` (each a kept
    // surface at its instances), in order, then `overlay` as
    // RenderMeshViewReusing draws it (its ground, its own surface if it has
    // one, its lines and joins). The spec's albedo is not read: each draw
    // names its own. `reuse` as RenderMeshViewReusing. Default nullptr.
    virtual void* RenderMeshViewDraws(const MeshDrawList& overlay, const MeshSurfaceDraw* draws, size_t drawCount,
                                      const MeshViewSpec& spec, void* reuse) {
        (void)overlay;
        (void)draws;
        (void)drawCount;
        (void)spec;
        (void)reuse;
        return nullptr;
    }

    // Work the renderer does by the clock, with no frame due: the mesh pass's
    // targets after a pass larger than the window, freed a second after the
    // last such pass (#1279; an idle session renders no frames, so no frame
    // rule can reach them). App::NextDeadline takes NextDeadline, and
    // App::Update and App::Service call ServiceDeadline, which does what is
    // due and nothing else: it marks no frame. Main thread. Default: none.
    virtual std::optional<std::chrono::steady_clock::time_point> NextDeadline() const { return std::nullopt; }
    virtual void ServiceDeadline() {}

    // A texture from single-channel bytes (RGB = 0, A = byte): the lasso
    // pipeline's per-node selection masks.
    virtual void* CreateTextureFromAlphaBytes(const uint8_t* alphaBytes,
                                               int width, int height) = 0;

    // Filter Operations (GPU compute)

    // Apply Gaussian blur to a texture
    // radius: blur radius in pixels (0-1000)
    // quality: 0=low (5x5), 1=medium (9x9), 2=high (15x15)
    // wrap: read round the image edge instead of clamping at it (a tiling
    // image; the Blur node's Edges)
    // Returns new texture handle or nullptr on failure
    virtual void* ApplyBlur(void* texture, float radius, int quality, bool wrap) = 0;

    // Apply sharpening using unsharp mask
    // amount: sharpening strength (0-2)
    // radius: blur radius for unsharp mask (0.1-16, matching the kernel's own
    //         33x33 extent cap and the Sharpen node's slider)
    // wrap: the low-pass reads round the image edge instead of clamping at it
    //       (a tiling image; the Sharpen node's Edges)
    // Returns new texture handle or nullptr on failure
    virtual void* ApplySharpen(void* texture, float amount, float radius, bool wrap) = 0;

    // Apply color adjustments to a texture
    // brightness: -1 to 1 (0 = no change)
    // contrast: 0 to 2 (1 = no change)
    // saturation: 0 to 2 (1 = no change)
    // hue: -180 to 180 degrees rotation
    // Returns new texture handle or nullptr on failure
    virtual void* ApplyColorAdjust(void* texture, float brightness, float contrast,
                                   float saturation, float hue) = 0;

    // Apply geometric transform to a texture
    // translateX, translateY: offset in pixels
    // scale: scale factor (1.0 = no change)
    // rotation: rotation angle in degrees
    // flipX, flipY: flip horizontally/vertically
    // Returns new texture handle or nullptr on failure
    virtual void* ApplyTransform(void* texture, float translateX, float translateY,
                                 float scale, float rotation, bool flipX, bool flipY) = 0;

    // Apply levels adjustment to a texture
    // inputBlack, inputWhite: input range (0-255)
    // gamma: midtone adjustment (0.1-10, 1.0 = no change)
    // outputBlack, outputWhite: output range (0-255)
    // Returns new texture handle or nullptr on failure
    virtual void* ApplyLevels(void* texture, float inputBlack, float inputWhite,
                              float gamma, float outputBlack, float outputWhite) = 0;

    // Apply mask to a texture
    // Uses mask's luminance to modulate the image's alpha channel
    // invert: if true, inverts the mask (white becomes transparent)
    // Returns new texture handle or nullptr on failure
    virtual void* ApplyMask(void* texture, void* mask, bool invert) = 0;

    // Composite overlay texture over base using Porter-Duff "over" operator
    // Standard alpha compositing: result = overlay + base * (1 - overlay.a)
    // Returns new texture handle or nullptr on failure
    virtual void* ApplyComposite(void* baseTexture, void* overlayTexture) = 0;

    // Invert colors of a texture (1 - color per channel, alpha preserved)
    // channels: 0=RGB, 1=R only, 2=G only, 3=B only
    // Returns new texture handle or nullptr on failure
    virtual void* ApplyInvert(void* texture, int channels) = 0;

    // Apply threshold to a texture (converts to black/white based on luminance)
    // threshold: 0-1 cutoff value
    // smoothness: 0 = hard cutoff, >0 = anti-aliased transition width
    // Returns new texture handle or nullptr on failure
    virtual void* ApplyThreshold(void* texture, float threshold, float smoothness) = 0;

    // Crop a texture to a sub-region (normalized 0-1 coordinates)
    // Returns new texture handle with cropped dimensions, or nullptr on failure
    virtual void* ApplyCrop(void* texture, float left, float top, float right, float bottom,
                            int& outWidth, int& outHeight) = 0;

    // Crop or extend a texture to new dimensions with a pixel offset.
    // The source content is placed at (offsetX, offsetY) in the output.
    // Areas outside the source bounds are filled with transparent black.
    // Handles both shrinking (crop) and growing (extend) in one operation.
    virtual void* CropExtendTexture(void* texture, int newWidth, int newHeight,
                                     int offsetX, int offsetY,
                                     int& outWidth, int& outHeight) = 0;

    // Split texture into 4 grayscale channel textures (R, G, B, A)
    // Returns true on success, fills outR/outG/outB/outA with new texture handles
    virtual bool ApplyChannelSplit(void* texture, void*& outR, void*& outG, void*& outB, void*& outA) = 0;

    // Merge up to 4 channel textures into a single RGBA texture
    // nullptr inputs use defaults (0 for RGB, 1 for A)
    virtual void* ApplyChannelMerge(void* texR, void* texG, void* texB, void* texA,
                                    int width, int height) = 0;

    // Tile/repeat a texture with optional mirroring
    virtual void* ApplyTile(void* texture, int repeatX, int repeatY,
                            float offsetX, float offsetY, bool mirror) = 0;

    // Remap luminance to a gradient (stops = flat array of [position, r, g, b] in 0-1 range;
    // stopAlphas = one alpha per stop, or nullptr for opaque stops). The stops
    // interpolate premultiplied, and the output is scaled by the input's alpha (#1212).
    virtual void* ApplyGradientMap(void* texture, const float* stops, int stopCount, const float* stopAlphas) = 0;

    // Flood Fill to Random Grayscale.
    // Per pixel: hash the input's (R,G,B) with `seed`, write a gray value
    // sampled from [bias - range/2, bias + range/2] clamped to [0,1].
    // Pixels with alpha == 0 are written as transparent black. Preserves
    // the FloodFill "same RGB in -> same gray out" contract: identical
    // input keys deterministically map to identical output values.
    virtual void* ApplyFloodFillRandomGrayscale(void* texture,
                                                float bias, float range,
                                                uint32_t seed) = 0;

    // Scatter: composite N instances of `stampTexture` into a fresh
    // outWidth x outHeight image, plus a per-instance ID buffer.
    // `instanceData` is a flat array of `instanceCount` rows, 16 floats per row:
    //   [cx, cy, scaleX, rotation_rad, opacity, idR_01, idG_01, idB_01,
    //    scaleY, tintR, tintG, tintB, softness, keepRand, pad, pad]
    // (cx, cy in output pixel space; idR/G/B in 0..1, the per-instance
    // colour written into the ID buffer wherever the stamp's alpha clears
    // 0.5: the FloodFill contract). No instance cap (#1146: the list is a GPU
    // buffer, culled per tile).
    // blendMode: 0 = over (default), 1 = max, 2 = add (#432 height-domain blends).
    // wrap: each copy is drawn at its nearest periodic image (runs off one
    // edge, back in at the other). maskTexture (may be null): a copy is kept
    // only where the mask's luma at its centre beats its keepRand.
    // angle (#1396; texture null or mode 0 = none): before the composite,
    // each copy's rotation gains the map's angle at its centre, read like the
    // mask (wrapped into the canvas, scaled to the map; its offsets wrap with
    // `wrap`). Mode 1: luma * turn (radians at white). Mode 2: the angle of
    // the map's contour through the centre, the stamp's up axis along it; the
    // gradient spans the copy's own size, and a flat map adds nothing.
    // atlas: each copy draws one cell of the stamp (ScatterAtlas).
    // place: with a mask, the mask picks where each copy lands, before the
    // angle pass, and keeps no copies of its own (ScatterPlace).
    // Returns true on success and writes both output texture handles; caller
    // adopts ownership.
    virtual bool ApplyScatter(void* stampTexture,
                              int outWidth, int outHeight,
                              const float* instanceData, int instanceCount,
                              const Color& bgColor, int blendMode,
                              bool wrap, void* maskTexture,
                              const ScatterAngleMap& angle,
                              const ScatterAtlas& atlas,
                              const ScatterPlace& place,
                              void** imageOut, void** idOut) = 0;

    // Particles (2026-09): render N ANALYTIC particles (no stamp texture)
    // into a fresh image + per-particle ID buffer. particleData is flat, 12
    // floats per particle (48-byte stride, the kernels' Particle struct):
    //   [cx, cy, radius_px, softness, opacity, rotation_rad, extra,
    //    idR_01, idG_01, idB_01, pad, pad]
    // shapeType: 0 disc, 1 ring (extra = thickness fraction of radius),
    // 2 streak (extra = length as a multiple of the radius). Coverage per
    // pixel = 1 - smoothstep(band*(1-softness), band, dist), ramp >= 1 px.
    // blendMode: 0 over (coverage union), 1 max, 2 add. No instance cap: the
    // list is a storage buffer the kernel tile-culls per threadgroup, and
    // the cull is order-preserving so the ID map's later-wins rule holds.
    virtual bool ApplyParticles(int outWidth, int outHeight,
                                const float* particleData, int particleCount,
                                int shapeType, const Color& color, const Color& bgColor,
                                int blendMode,
                                void** imageOut, void** idOut) = 0;

    // HSL color adjustment with optional hue targeting
    virtual void* ApplyHSLAdjust(void* texture, float hue, float saturation, float lightness,
                                 float targetHue, float targetRange, float targetFalloff) = 0;

    // Warp/displace using a displacement map (R=X offset, G=Y offset, 0.5=neutral)
    // wrap: a source pixel pushed past one edge is read from the other (a
    // tiling image; the Warp node's Edges)
    virtual void* ApplyWarp(void* sourceTexture, void* displacementTexture, float strength, bool wrap) = 0;

    // SDF Shape generation (GPU compute) - produces two textures
    // shapeType: 0-24 (circle, box, roundedBox, etc.)
    // size, edgeBand, rotation, offsetX, offsetY: universal params
    // paramA-D: shape-specific packed parameters
    // fillColor, edgeColor, bgColor: colors for the image output
    // sdfOut: receives grayscale SDF texture handle
    // imageOut: receives colored image texture handle
    // Returns true on success, false on failure
    virtual bool GenerateSDFShapeTexture(int width, int height, int shapeType,
                                         float size, float edgeBand, float rotation,
                                         float offsetX, float offsetY,
                                         float paramA, float paramB, float paramC, float paramD,
                                         const Color& fillColor, const Color& edgeColor, const Color& bgColor,
                                         void** sdfOut, void** imageOut,
                                         // imageOut at RGBA32F (Bit Depth 32); sdfOut is 16F always.
                                         bool float32 = false,
                                         // #1213: shape space is isotropic, the long side spanning
                                         // -1..1. stretch keeps the per-axis -1..1 of boards saved
                                         // before (sdfShape paramsVersion < 3).
                                         bool stretch = false) = 0;

    // Brush Painting Operations (GPU compute, in-place)

    // Create a blank solid-color texture
    // Returns texture handle or nullptr on failure
    virtual void* CreateBlankTexture(int width, int height, float r, float g, float b, float a) = 0;

    // As CreateBlankTexture, but RGBA16F (#574 Phase B).
    //
    // For the IN-FLIGHT stroke buffer only. Dabs accumulate into that buffer
    // before one composite onto the 8-bit layer at CommitStroke, and at 8 bits
    // a sub-LSB increment rounds to zero: measured, thirty scrubs at flow 0.004
    // deposited NOTHING. 16F holds the partial sums so the stroke lands.
    //
    // Storage stays 8-bit deliberately - this does not make layers, undo
    // snapshots or .mage tiles wider (that is #328, parked). Both platforms'
    // stamp kernels are format-agnostic (texture2d<float, access::read_write> /
    // RWTexture2D<float4> over a format-inheriting UAV), so no kernel changes.
    virtual void* CreateBlankTextureF16(int width, int height, float r, float g, float b, float a) = 0;

    // Stamp a circular brush dab in-place onto a texture.
    // blendMode: 0=normal, 1=erase, 2=stroke layer
    // renderingMode: 0..5 — Procreate-style watercolor compositing mode used
    //   when blendMode == 2. 0..3 = Glaze family (overlap doesn't accumulate),
    //   4..5 = Blending family (overlap accumulates). 0 = Light Glaze, plain
    //   max-alpha, the safe default.
    // maskTex (optional, R8 alpha texture sized to the canvas): when non-null,
    //   per-fragment output alpha is multiplied by mask.r at the same texCoord.
    //   Used by the lasso tool to clip dabs to the active selection at sub-
    //   pixel fidelity. Mask dimensions must match the destination canvas.
    // grainOffsetX/Y: per-stroke grain UV offset in pixels. Applied only when
    // grainMode == 0 (Moving, per CanvasBindings), so overlapping strokes
    // sample different parts of the grain texture and fill each other's grain
    // holes instead of stacking to opaque. grainMode == 1 (Texturized) ignores
    // it and stays page-fixed.
    // buildup (0..1, stroke-layer Glaze modes only): intra-stroke accumulation
    //   rate. 0 = flat max-alpha Glaze. >0 adds a Porter-Duff-style deposit
    //   per dab, capped
    //   at the dab's PRE-GRAIN envelope, so repeated passes over the same spot
    //   fill grain/shape holes toward solid without ever hardening soft edges
    //   or exceeding the brush opacity. Callers must pass the value only on a
    //   dab's FINAL fire (catch-up re-stamps pass 0) to keep re-stamping
    //   idempotent.
    // grainApply: how the grain modulates the stamp. 0 = multiply (soft
    //   alpha modulation by lerp(1, grain, grainDepth) — wet media). 1 =
    //   height/stencil (dry media): the grain is a height field, the
    //   per-dab opacity is the cut depth into it, and paint that lands is
    //   FULL-strength (Photoshop texture-"Height" semantics). Height mode
    //   is what makes crossing pencil strokes NOT darken each other —
    //   covered pixels are already at the full envelope.
    // aliasedShape (the Pixel brush, docs/brush-pixel.md): 0 = the
    //   antialiased stamp above. 1 = round, 2 = square: coverage is binary
    //   at the pixel centre (inside the radius-wide disc, or the box whose
    //   half-width is the radius), with no hardness falloff and no edge
    //   rim. Callers pass whole-pixel centres and radii (PixelStepper.h).
    //   Batch-wide in BrushStampBatch.
    // grainMovement (moving grain only): 0 = grain pinned to the canvas.
    //   1 = pinned to the dab, so it smears along the stroke.
    virtual void BrushStamp(void* texture, float x, float y, float radius, float hardness,
                            float r, float g, float b, float a, float opacity, int blendMode,
                            int renderingMode,
                            void* grainTex = nullptr, int grainW = 0, int grainH = 0,
                            float grainDepth = 0.0f, float grainScale = 1.0f,
                            int grainMode = 0, float grade = 0.0f,
                            void* maskTex = nullptr,
                            float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                            float buildup = 0.0f, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f,
                            int aliasedShape = 0, float grainMovement = 0.0f) = 0;

    // Stamp a textured brush dab in-place onto a texture using a shape texture as alpha mask.
    // shapeTex red channel is used as the alpha mask. rotation is in radians.
    // roundness (0..1, 1 = circle) squashes the dab's minor axis in its rotated
    // local frame into an ellipse; flipX/flipY mirror the shape on its local axis.
    // See BrushStamp for renderingMode + maskTex semantics.
    virtual void BrushStampTextured(void* texture, void* shapeTex, float x, float y, float radius,
                                    float hardness, float r, float g, float b, float a,
                                    float opacity, int blendMode, float rotation,
                                    int renderingMode,
                                    void* grainTex = nullptr, int grainW = 0, int grainH = 0,
                                    float grainDepth = 0.0f, float grainScale = 1.0f,
                                    int grainMode = 0, float grade = 0.0f,
                                    void* maskTex = nullptr,
                                    float roundness = 1.0f, bool flipX = false, bool flipY = false,
                                    float grainOffsetX = 0.0f, float grainOffsetY = 0.0f,
                                    float buildup = 0.0f, int grainApply = 0, float grainDetail = 0.5f, float grainDepthMin = -1.0f, float grainMovement = 0.0f) = 0;

    // The device's float-store rounding as measured at init (see
    // StoreRoundingProbe). A renderer that does not probe reports Unprobed.
    virtual const StoreRoundingProbe& GetStoreRoundingProbe() const = 0;
    // Tests: make the fused stamp round through the texture whatever the probe
    // said, so kernel parity judges the fence path on every machine.
    virtual void SetForceFusedRoundFenceForTests(bool) = 0;
    // Tests: how many times an op wanted to write a texture in place on the
    // GPU and could not, since the renderer started (D2D: a bitmap with no
    // UAV, so the op fell back to the CPU or returned false; #801). Metal
    // textures are always writable: 0.
    virtual uint32_t ComputeWriteRefusalsForTests() const = 0;
    // Tests: the GPU memory this process holds now, for tests that bound a
    // leak (#1276). Metal: the device's currentAllocatedSize less the window's
    // drawables (#1426); D3D: this
    // process's dedicated video memory in use (QueryVideoMemoryInfo, local
    // segment). -1 when it can't be read.
    virtual double GPUBytesAllocatedForTests() const = 0;
    // Tests: gives back freed GPU memory the driver still counts to this
    // process, so the reading above moves with the next texture. D3D only:
    // Metal frees at once.
    virtual void TrimFreedGPUMemoryForTests() {}
    // Tests (#1426): what the window's drawables hold, left out of the GPU
    // reading since the Mac's pool grows at no fixed frame; 0 on D3D.
    virtual double DrawableBytesForTests() const = 0;
    // Tests (#1426): hold `count` (0-2) drawables unpresented, so the next
    // frame grows the pool; 0 gives them back. The number held, -1: no pool.
    virtual int HoldDrawablesForTests(int count) = 0;
    // Tests: the bytes of the mesh pass's kept depth and supersample targets
    // (#1279), what the renderer itself holds, where the GPU reading cannot
    // tell a kept target from memory the driver caches for the process (D3D).
    virtual double MeshTargetBytesForTests() const = 0;
    // Tests (#1250): a picture file decoded to straight RGBA floats, 4 per
    // pixel, so a float EXR can be checked past 8 bits. False where the
    // platform has no float decode (Windows writes no EXR, #888).
    virtual bool ReadFloatImageForTests(const std::string& path, int& width, int& height, std::vector<float>& rgba) {
        (void)path; (void)width; (void)height; (void)rgba; return false;
    }

    // Batch stamp multiple circular brush dabs in a single command buffer.
    // Arrays xs, ys, sizes, opacities must each have `count` elements.
    // See BrushStamp for maskTex semantics — the same mask applies to every dab.
    // buildups (optional, `count` elements): per-dab buildup rate — per-dab
    // because a batch mixes final fires (brush buildup value) with growth
    // re-stamps (0). Null = all zero.
    virtual void BrushStampBatch(void* texture, int count,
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
                                  int aliasedShape = 0, float grainMovement = 0.0f) = 0;

    // Batch stamp multiple textured brush dabs in a single command buffer.
    // Arrays xs, ys, sizes, opacities, rotations must each have `count` elements.
    // See BrushStamp for maskTex semantics — the same mask applies to every dab.
    virtual void BrushStampTexturedBatch(void* texture, void* shapeTex, int count,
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
                                          const float* roundnesses = nullptr, float grainMovement = 0.0f) = 0;

    // Smudge dab: read the texture around (prevX, prevY) and blend the sampled
    // color into the texture at (curX, curY) in place. Reads and writes the
    // same texture, so each dab must be issued on its own command buffer (or
    // with a memory barrier) so later dabs see earlier dabs' writes.
    //   strength: 0 = no effect, 1 = pure replacement with sampled color
    //   opacity:  per-dab moderator on top of strength (pressure/flow dynamics)
    //   hardness: 0 = soft falloff, 1 = hard circular edge (same as BrushStamp)
    //   maskTex:  see BrushStamp. The blend amount is multiplied by mask at the
    //             write position; the sampled color is lerped toward `existing`
    //             by `1 - mask(srcCoord)`, so smudge inside a selection never
    //             pulls in pixels from outside the selection.
    virtual void BrushSmudge(void* texture, float curX, float curY,
                             float prevX, float prevY,
                             float radius, float hardness,
                             float strength, float opacity,
                             void* maskTex = nullptr) = 0;

    // Wet-mix dab (Brush node Wet Mix: Pull / Dilution / Charge / Blur).
    // `pickupTex`: dab-sized pickup buffer that travels with the dab (Krita's
    // smudge buffer); stamped each dab, refreshed from the canvas, so paint
    // travels at brush speed at any spacing. Per footprint pixel:
    //   1. soften:  lerp toward a box blur of its neighbourhood (p.blurRadius).
    //   2. drag:    lerp toward the sampled paint at the same dab-relative
    //               texel, pickup / pickupRef (#682), by stampStrength x
    //               footprint. Premultiplied: dragged transparency erodes; an
    //               empty texel drags nothing.
    //   3. deposit: brush colour moved toward the buffer's average by its load
    //               (the buffer holds picked-up paint only; fresh paint
    //               displaces it by p.fresh), stroke-layer coverage rules
    //               (Glaze flat / Blending / buildup), alpha x p.deposit.
    //   4. pickup:  buffer texel toward the new canvas pixel by pickup x
    //               footprint; `pickupRef` toward 1 by the same take.
    // Pull = pickup:fresh ratio (Canvas derives per-dab rates from dab
    // distance): carried colour trails ~1 / (2 (1 - pull)) brush widths.
    // Targets (the commit's stroke composite still runs: blend, opacity,
    // edges, wash blur, alpha lock):
    //   `wetBase`    copy of the layer; drag and soften write it in place.
    //   `depositTex` transparent stroke buffer; alpha = coverage; keep 16F.
    //   Canvas under the brush = over(depositTex, wetBase).
    // `pickupTex` cleared to transparent at stroke start. `pickupRef` (same
    // dims, .r, cleared to 0): the load a fully opaque canvas would leave
    // under the rates actually run, so pickup / pickupRef stays exact as
    // per-dab rates change (pressure size, jittered pull). Own-texel only, no
    // snapshot. `shapeTex` null = round. One dispatch writes all three
    // read_write buffers; callers serialize dabs.
    // Races: neighbourhood taps (blur box, pickup average) must not read the
    // live buffers (another thread writes them: stable on Apple, divergent on
    // D3D11). Caller supplies per-stroke snapshots `wetSnap` / `depSnap` /
    // `pickupSnap`; the renderer blits the dab region (+ blur margin) of
    // wetBase / depositTex and all of pickupTex into them before the dispatch,
    // and taps read those (the pre-dab state).
    // Own-texel reads use the live buffers (single writer). Snapshots alias
    // nothing; dims match their buffer.
    virtual void BrushStampWet(void* wetBase, void* depositTex, void* pickupTex,
                               void* pickupRef,
                               void* wetSnap, void* depSnap, void* pickupSnap,
                               void* shapeTex, void* grainTex, int grainW, int grainH,
                               void* maskTex, const WetStampParams& p) = 0;

    // Clone stamp: copy pixels from a fixed source offset onto the dab. Unlike
    // BrushSmudge, the source is read from a SEPARATE texture (`sourceTex`,
    // typically the pre-stroke snapshot or another layer) so overlapping
    // source/destination never feed back. The sampled color is stamped over the
    // existing pixel by falloff*opacity.
    //   sourceTex: clone source (read-only); srcPos = pixelPos - (offX, offY)
    //   offX/offY: clone offset captured at the source-anchor click
    //   maskTex:   see BrushStamp. Clips the WRITE side so clone only paints
    //              inside the selection; the source side is unmasked.
    virtual void BrushClone(void* texture, void* sourceTex,
                            float curX, float curY,
                            float offX, float offY,
                            float radius, float hardness,
                            float opacity,
                            void* maskTex = nullptr) = 0;

    // Healing brush (Tier A): like BrushClone, but tone-matched. Keeps the
    // source's high-frequency detail and swaps its low-frequency tone for the
    // destination's, using a pre-blurred snapshot:
    //   healed = sharp(src) - blurred(src) + blurred(dest)
    // so a sampled patch blends into the surrounding tone with no hard seam.
    //   sourceTex:  sharp pre-stroke snapshot (read-only)
    //   blurredTex: low-passed pre-stroke snapshot (read-only)
    //   offX/offY:  clone offset (srcPos = pixelPos - offset)
    //   maskTex:    clips the WRITE side (heal only paints inside the selection).
    virtual void BrushHeal(void* texture, void* sourceTex, void* blurredTex,
                           float curX, float curY,
                           float offX, float offY,
                           float radius, float hardness,
                           float opacity,
                           void* maskTex = nullptr) = 0;

    // Poisson seamless heal (Tier B, #340): gradient-domain blend. Solves
    // laplacian(f) = laplacian(source) inside the bbox, f = dest (snapshot) on
    // the boundary, via `iterations` Jacobi steps. source = snapshot sampled at
    // (offX, offY); the result's bbox region is written back into `texture`.
    virtual void PoissonHeal(void* texture, void* snapshotTex,
                             float offX, float offY,
                             int x0, int y0, int x1, int y1, int iterations) = 0;

    // Wet Edges: the dried-wash outline (in-place). strength 0-1.
    virtual void ApplyWetEdges(void* texture, float strength) = 0;
    // Region form for the LIVE preview: read `src` (the whole stroke buffer;
    // the rim looks up to ~9 px around a pixel) and write only [x,y,w,h] of
    // `dst`. Same maths as ApplyWetEdges; it shows the outline while the
    // Watercolor stroke is drawn (Burnt Edges / Wash Blur stay lift-only).
    virtual void ApplyWetEdgesRegion(void* src, void* dst, int x, int y, int w, int h,
                                     float strength) = 0;


    // Apply burnt edges effect: darken self-intersection boundaries (in-place)
    // blendMode: 0=multiply, 1=colorBurn, 2=linearBurn
    virtual void ApplyBurntEdges(void* texture, float strength, int blendMode) = 0;


    // Blur a texture: creates a copy, applies separable Gaussian blur, returns blurred copy
    // sigma: blur sigma in pixels
    // Returns new texture handle or nullptr on failure
    virtual void* BlurTexture(void* texture, float sigma) = 0;

    // Copy a texture (snapshot for undo). Returns new texture handle or nullptr.
    virtual void* CopyTexture(void* texture) = 0;

    // A mipmapped copy of `level0`, same size and format, for a read at a mip
    // level (the Shader node's tex2Dlod, over a linear-light premultiplied
    // RGBA16F input). Levels 1..N are generated from level 0 as stored (a box
    // downsample, done by the GPU). `authoredLevels`, when given, then
    // replace levels 1..k in order, each copied as is; each must be exactly
    // that level's size (max(1, w >> level)) and level0's format, or the call
    // fails. The source is not changed. Returns a new texture or nullptr.
    virtual void* BuildMipChain(void* level0, const std::vector<void*>& authoredLevels) = 0;

    // Clear an existing texture to a solid color in-place
    virtual void ClearTexture(void* texture, float r, float g, float b, float a) = 0;

    // Rotate texture 90 degrees with dimension swap
    // clockwise: if true, rotates clockwise (CW), otherwise counter-clockwise (CCW)
    // Returns new texture with swapped dimensions (width becomes height, height becomes width)
    virtual void* RotateTexture90(void* texture, bool clockwise) = 0;

    // Resize/resample texture to new dimensions: bilinear when magnifying,
    // a box average when minifying (up to 16 taps an axis; past 16:1 the
    // taps spread across the footprint, #570). nullptr on failure.
    virtual void* ResizeTexture(void* texture, int newWidth, int newHeight) = 0;

    // Resize texture and read all pixels to CPU in a single GPU submission.
    // More efficient than separate ResizeTexture + ReadTextureData (one stall instead of two).
    // pixelData must be pre-allocated to newWidth * newHeight * 4 bytes (RGBA8).
    virtual bool ResizeAndReadTexture(void* texture, int newWidth, int newHeight,
                                      uint8_t* pixelData) = 0;

    // Per-key region statistics (#503)

    // One entry per distinct 24-bit RGB key ((r<<16)|(g<<8)|b) found in an
    // ID-map texture (alpha == 0 pixels are ignored). Sums are exact u64 so
    // centroids stay precise at any canvas size.
    struct KeyStatsEntry {
        uint32_t key;
        uint32_t count;
        uint64_t sumX, sumY;
        uint32_t minX, minY, maxX, maxY;
    };

    // GPU per-key reduction over an RGB-keyed ID map (flood-fill regions).
    // Replaces the full-canvas readback + per-pixel CPU scan the floodFillTo*
    // executors used: one atomic-hash dispatch, then only the tiny table
    // crosses back to the CPU. Returns false when the key count exceeds the
    // table capacity (caller falls back to its CPU path) or on failure.
    // Entry order is unspecified (atomic slot claim order) — callers must not
    // depend on it. Integer atomics keep the stats platform-exact.
    virtual bool ComputeKeyStats(void* keyMapTexture, int width, int height,
                                 std::vector<KeyStatsEntry>& outStats) = 0;

    // Flood Fill's region labels: a pixel is foreground when
    // the Rec.601 luma of its stored rgb is at least threshold, and each
    // foreground pixel gets its region's smallest raster index + 1, packed
    // R | G<<8 | B<<16 | A<<24 into an RGBA8 texture the input's size;
    // background is 0. connectivity 4 or 8. Union-find over a uint buffer with
    // atomic-min hooking, so three passes at any size and shape (labels moved
    // one pixel a pass before, and a region whose inside path passed the pass
    // count split). Never waits on the GPU. Returns the texture (caller adopts
    // ownership) or nullptr on failure.
    virtual void* LabelComponents(void* texture, float threshold, int connectivity) = 0;

    // Flood Fill to Position, BBox Size and Gradient on the GPU (#1306): each
    // pixel of an RGB-keyed region map (alpha 0 is background) gets a value
    // from its key's region. mode 0: the centroid, R = x and G = y as bytes
    // of 0..1 over the image, B 0, A 1. mode 1: the bounding box's width and
    // height over the image's, the same way. Both round exactly, half up.
    // mode 2: a grey ramp across the region's box at an angle hashed from
    // gradientSeed and the key, in float. Background is 0. The output is the
    // input's size, float when the input is float, RGBA8 otherwise. Regions
    // live in a GPU hash table that holds 49152; *verdictOut gets a 1x1 RGBA8
    // texture (caller adopts it) whose R is 1 when there were more, and then
    // the output is wrong and must not be shown. Never waits on the GPU.
    // Returns the output (caller adopts it) or nullptr on failure.
    virtual void* ApplyKeyRegions(void* keyMap, int mode, uint32_t gradientSeed, void** verdictOut) = 0;

    // Custom Shader Execution

    // Output pixel format for a custom shader (#429). Default RGBA8 keeps every
    // existing caller unchanged. RGBA16F is opt-in for data intermediates whose
    // 8-bit quantization bands under specular (bevel/distance height ramps).
    // MatchInput allocates the output at the input texture's format so a grayscale
    // transformer in the chain doesn't collapse a 16F upstream back to 8-bit.
    // RGBA32F (#430) holds sub-pixel seed coords for the AEDT distance transform
    // (16F loses precision past ~512px). Appended so RGBA8/RGBA16F/MatchInput keep
    // their values.
    enum class ShaderOutputFormat { RGBA8 = 0, RGBA16F = 1, MatchInput = 2, RGBA32F = 3 };

    // A texture's storage, as a MatchInput hop would allocate its output:
    // RGBA32F, RGBA16F, or RGBA8 for every 8-bit format (BGRA8 included).
    // Lets a node take a float-exact path for a float input (Auto Levels'
    // min / max, docs/design/height-precision.md rule 3).
    virtual ShaderOutputFormat GetTextureFormat(void* texture) = 0;

    // Result of compiling and running a custom shader
    struct ShaderResult {
        void* texture = nullptr;   // Output texture (nullptr on failure)
        std::string error;         // Compilation/execution error message (empty on success)
    };

    // Compile and execute a custom compute shader on an input texture.
    // source: complete platform-native shader source (MSL on macOS, HLSL on Windows)
    // inputTexture: input texture for the shader (may be nullptr for generators)
    // width, height: output texture dimensions
    // params: 4-component uniform vector (x=time, y=aspect, z/w=user-defined)
    // additionalTextures: extra textures bound to slots 3+ (for multi-input shaders)
    // userUniforms: packed user-declared uniforms (4 floats per slot) bound at buffer slot 1
    // outputFormat: output pixel format (#429; default RGBA8 = unchanged behavior)
    // Caches compiled pipelines by source hash — only recompiles when source changes.
    // Returns ShaderResult with output texture or error message.
    virtual ShaderResult CompileAndRunShader(const std::string& source,
                                             void* inputTexture,
                                             int width, int height,
                                             float paramX, float paramY,
                                             float paramZ, float paramW,
                                             const std::vector<void*>& additionalTextures = {},
                                             const std::vector<float>& userUniforms = {},
                                             ShaderOutputFormat outputFormat = ShaderOutputFormat::RGBA8) {
        return { nullptr, "Not implemented" };
    }
};

} // namespace magerie
