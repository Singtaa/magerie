#pragma once

#include "renderer/IRenderer.h"
#include <string>
#include <vector>
#include <span>
#include <unordered_map>
#include <functional>
#include <memory>
#include <mutex>
#include <atomic>
#include <cstdint>

namespace magerie {

class TaskQueue;

// Metadata for a registered texture
struct TextureEntry {
    void* texture = nullptr;          // Platform texture handle
    int width = 0;
    int height = 0;
    int refCount = 1;                 // Reference counting for cleanup
    bool isGPUTexture = true;         // True if GPU-backed, false if CPU placeholder
    std::string sourcePath;           // The file it was loaded from (LoadImageFromFile), else empty
};

// Refcounted id -> renderer texture map; JS and the pipeline hold ids, never handles.
// Ids: "tex_N", N from 1, never reused.
// Ownership: every method returning a new id (out-param variants too) hands the
// caller one reference. Exceptions: CompositeLayers with a destTextureId returns
// that id unretained; GetTexture returns a borrowed handle. ReleaseTexture drops
// one reference and frees at zero; unknown ids and extra releases are ignored.
// Clear() frees everything.
// Failure: "" for an id, false for bool / out-param (outputs already freed),
// { "", error } from CompileAndRunShader.
// Threading: _mutex guards the id map only, never a renderer call. Main thread,
// except the eval lane's native executors (MakeTexture over the IRenderer ops
// they list, GetTextureInfo, Retain/ReleaseTexture, Begin/CommitKernelBatch) and
// DecodeImageFromData (any thread). An off-main caller holds a reference for as
// long as it uses a GetTexture handle (the Pipeline's epoch retain).
class TextureRegistry {
public:
    explicit TextureRegistry(IRenderer* renderer);
    ~TextureRegistry();

    // Disable copy
    TextureRegistry(const TextureRegistry&) = delete;
    TextureRegistry& operator=(const TextureRegistry&) = delete;

    // Called on every write into an existing texture (WriteTexture, Blit*,
    // CompositeLayers into a dest, DrawCanvas2D, Brush*, ClearTexture),
    // so a texture on screen is redrawn whatever triggered the write (#932).
    // Main thread, like the writers. The App installs it.
    void SetContentChangedHook(std::function<void()> hook) { _onContentChanged = std::move(hook); }
    // Bumped when a texture joins or leaves the registry: an element that
    // looks its texture up by id each frame (ImageElement, a layer mask) then
    // draws something else, with no setter to mark it. Any thread; App reads
    // it at render time (#1116).
    uint64_t MembershipGeneration() const { return _membershipGeneration.load(std::memory_order_relaxed); }

    // Register a new texture and return its ID
    // Takes ownership of the texture handle
    std::string RegisterTexture(void* texture, int width, int height);

    // Get texture by ID (returns nullptr if not found)
    void* GetTexture(const std::string& id) const;

    // Get texture metadata (returns false if not found)
    bool GetTextureInfo(const std::string& id, int& width, int& height) const;
    // A 1x1: a colour, not a picture (an unwired Material control). It looks
    // the same at any UV, so a mesh with none can still show it.
    bool IsOneColour(const std::string& id) const {
        int width = 0, height = 0;
        return GetTextureInfo(id, width, height) && width == 1 && height == 1;
    }

    // IRenderer::GetTextureFormat by id; false for an unknown id.
    bool GetTextureFormat(const std::string& id, IRenderer::ShaderOutputFormat& format) const;

    // How far a texture's footprint exceeds an RGBA8 one of its size: 4 bytes a
    // pixel for RGBA16F, 12 for RGBA32F, 0 for 8-bit or an unknown id. The
    // pipeline cache adds it to the executors' 4-bytes-a-pixel estimate, so its
    // caps see a float height as it is (docs/design/height-precision.md).
    uint64_t BytesOverRGBA8(const std::string& id) const;

    // The file a texture was loaded from (LoadImageFromFile); empty for a
    // texture made any other way, or an unknown id. The dab-stream tap names
    // a brush's shape and grain by it (DabStreamTap.h, TextureIdentity).
    std::string GetSourcePath(const std::string& id) const;

    // Increment reference count
    void RetainTexture(const std::string& id);

    // Decrement reference count, release if zero
    void ReleaseTexture(const std::string& id);

    // Check if texture exists
    bool HasTexture(const std::string& id) const;

    // Get current texture count (for debugging/stats)
    size_t GetTextureCount() const;

    // The test runner's sweep (#1271, TextureTestBindings.cpp; no app caller).
    // Ids are never reused, so "made since a mark" is every live id at or past
    // the number NextIdNumber() gave then. SweepSince counts those and their
    // bytes (4 a pixel, plus BytesOverRGBA8), and with `release` frees each
    // whatever its count of references, with its decode cache entry. Main
    // thread, with nothing off-main holding a handle (between test suites).
    uint64_t NextIdNumber() const { return _nextId.load(std::memory_order_relaxed); }
    struct SweepResult { size_t count = 0; uint64_t bytes = 0; };
    SweepResult SweepSince(uint64_t firstIdNumber, bool release);

    // Read texture pixel data to CPU buffer (RGBA8)
    bool ReadTextureData(const std::string& textureId, std::vector<uint8_t>& outData, int& outWidth, int& outHeight);
    bool ReadTextureDataFloat(const std::string& textureId, std::vector<float>& outData, int& outWidth, int& outHeight);

    // A texture's pixels as straight 8-bit RGBA, row 0 the top, the numbers
    // the exporters write into a PNG (TextureRegistryStraight.cpp): a float
    // texture divided by alpha in float (StraightAlpha.h), an 8-bit one as
    // (c * 255 + a / 2) / a, alpha 0 as 0, 0, 0, 0. With `width` and `height`
    // (0 for its own size) the GPU scales it down first, premultiplied, as
    // a box average (halves first past 16:1), so a large step does not
    // alias. `id` is borrowed: never released here. `error` says why when it
    // returns false: no renderer, no such texture, past `maxSide` a side.
    // Main thread; one synchronous read.
    struct StraightRead {
        int width = 0, height = 0;
        std::vector<uint8_t> rgba;
        std::string error;
    };
    bool ReadStraightRGBA8(const std::string& id, int width, int height, int maxSide, StraightRead& out);

    // Async readback (#766): IRenderer::BeginReadback and friends by texture
    // id. A 0 ticket means "read synchronously instead".
    uint64_t BeginReadback(const std::string& textureId);
    IRenderer::ReadbackState PollReadback(uint64_t ticket, IRenderer::ReadbackView& out);
    IRenderer::ReadbackState WaitReadback(uint64_t ticket, IRenderer::ReadbackView& out);
    void CancelReadback(uint64_t ticket);
    // A Ready view as tightly packed RGBA8 (BGRA swapped, row padding
    // dropped) into `out` (width*height*4 bytes). Any thread.
    static void CopyReadbackToRGBA(const IRenderer::ReadbackView& view, uint8_t* out);
    // Main thread: an async readback whose landing calls `done` from
    // TickReadbacks, with a Ready view (readable from any thread while a copy
    // of it lives) or Failed. False when BeginReadback cannot take the texture
    // (a float format, no support): `done` never runs, and the caller reads
    // synchronously (ReadTextureData). Color Drop's map (#1392); Color
    // Palette's downsample and the key-region verdict queue on it too.
    using ReadbackDone = std::function<void(IRenderer::ReadbackState, const IRenderer::ReadbackView&)>;
    bool ReadbackThen(const std::string& textureId, ReadbackDone done);
    // Main thread, once a frame (App::Update): the copies that have landed go
    // to their callbacks. None pending is a no-op.
    void TickReadbacks();
    // A copy is in flight: App keeps frames coming until it lands.
    bool HasPendingReadbacks() const { return !_readbacks.empty(); }

    // Export texture to image file on disk (IRenderer::ExportTextureToFile).
    // quality: 0-100 (JPEG, WebP). straight: RGB is already straight.
    bool ExportTextureToFile(const std::string& textureId, const std::string& path,
                             const std::string& format, int quality, bool straight);

    // Clear all textures (releases all GPU resources)
    void Clear();

    // Compute batch (AGR P3.3)
    //
    // Batch consecutive GPU kernels into one command submission. Call
    // BeginKernelBatch before a slice body and CommitKernelBatch after; the
    // Apply*/Create* methods append to the shared command buffer instead of
    // committing immediately, so the GPU stays fed across the whole chain.
    void BeginKernelBatch()  { if (_renderer) _renderer->BeginComputeBatch(); }
    void CommitKernelBatch() { if (_renderer) _renderer->CommitComputeBatch(); }

    // IRenderer ops by texture id (#922 M31): the registry resolves the ids,
    // runs `op` on their handles and registers or reports the result, so a
    // new op needs no method here. An input must name a texture, unless it is
    // Optional(id): then an empty or unknown id resolves to null, size 0 x 0.
    struct Input {
        Input(std::string id) : id(std::move(id)) {}
        Input(const char* id) : id(id) {}
        std::string id;
        bool optional = false;
    };
    static Input Optional(std::string id) { Input in(std::move(id)); in.optional = true; return in; }
    // What `op` gets: tex[i] is input i's handle, tex.Size(i) its size.
    struct Inputs {
        std::span<void* const> textures;
        std::span<const std::pair<int, int>> sizes;
        void* operator[](size_t i) const { return textures[i]; }
        std::pair<int, int> Size(size_t i) const { return sizes[i]; }
    };

    // Makes a texture. `width` and `height` start at the first input's size
    // (0 x 0 with none); `op` sets them when its output differs. "" when the
    // renderer, a required input or the result is missing.
    using MakeOp = std::function<void*(IRenderer& gpu, Inputs inputs, int& width, int& height)>;
    std::string MakeTexture(const std::vector<Input>& inputIds, const MakeOp& op);

    // Writes into the texture `destId` (the content-changed hook fires once
    // it resolves). False when the renderer, dest or a required input is
    // missing, else what `op` returns.
    using WriteOp = std::function<bool(IRenderer& gpu, void* dest, Inputs inputs)>;
    bool WriteTexture(const std::string& destId, const std::vector<Input>& inputIds, const WriteOp& op);

    // Per-layer input for CompositeLayers. Id-keyed mirror of
    // `IRenderer::LayerCompositeInput` (which takes raw void* texture
    // pointers); the registry resolves `textureId` to a void* before
    // dispatching to the renderer.
    struct LayerInput {
        std::string textureId;
        float       opacity      = 1.0f;
        int         blendMode    = 0;
        bool        clippingMask = false;
        int         clipBaseIdx  = -1;
    };

    // Composite a layer stack into a single output texture in one pass.
    // Layers are bottom-to-top (#199).
    //
    // destTextureId (optional):
    //   - "": allocate a fresh output and return its id (the caller releases it).
    //   - non-empty: write into that texture in place and return its id; no new
    //     texture is registered (the native paint live preview's cached
    //     compositeTextureId, #199 step 5).
    // region (optional, #215):
    //   - nullptr: the full canvas.
    //   - non-null: only pixels inside the region; the rest keep their content.
    //     Requires a non-empty destTextureId (in place only).
    //
    // The renderer hides the 16-layer kernel cap by chunked dispatch (#199 step
    // 7). Returns "" on failure (mismatched dimensions, an unresolved texture id,
    // a chunking-unsafe clip-mask group, an unimplemented platform).
    std::string CompositeLayers(const std::vector<LayerInput>& layers,
                                int width, int height,
                                const std::string& destTextureId = "",
                                const IRenderer::CompositeRegion* region = nullptr);

    // Region blit (Phase 5 — lasso pixel translation). All three are in-place
    // ops on destId; src can be a different size than dest. See IRenderer.h
    // for the full semantics.
    void BlitTexture(const std::string& destId, const std::string& srcId,
                      int dstX, int dstY, int srcX, int srcY, int w, int h,
                      int blendMode, float opacity);
    // Many BlitTexture rects in one submission (IRenderer::BlitTextureRects).
    void BlitTextureRects(const std::string& destId, const std::string& srcId,
                          const std::vector<IRenderer::BlitRect>& rects,
                          int blendMode, float opacity);
    void BlitTextureMasked(const std::string& destId, const std::string& srcId,
                            const std::string& maskId,
                            int dstX, int dstY, int srcX, int srcY, int w, int h,
                            int blendMode, float opacity);
    void BlitTextureAffine(const std::string& destId, const std::string& srcId,
                            int dstX, int dstY, int dstW, int dstH,
                            float scaleX, float scaleY, float rotation,
                            int blendMode, float opacity);
    bool BlitTextureAffineClipped(const std::string& destId, const std::string& srcId, const std::string& clipId,
                                  int dstX, int dstY, int dstW, int dstH,
                                  float scaleX, float scaleY, float rotation,
                                  int blendMode, float opacity);

    // Replay a recorded Canvas2D display list into destId (#348).
    // Resolves destId + each DRAW_IMAGE source id to a texture and forwards to
    // the renderer's single-pass DrawCanvas2D. `ops` is the [opcode, ...args]
    // f64 stream (js/src/canvas2d/commandList.ts); `srcIds[i]` backs the
    // DRAW_IMAGE ref index i (unresolved ids pass through as nullptr).
    void DrawCanvas2D(const std::string& destId, int width, int height, float pixelRatio,
                       const double* ops, size_t opCount,
                       const std::vector<std::string>& srcIds);

    // Create a premultiplied RGBA8 texture from raw bytes (width*height*4).
    // Used by Canvas BlobStore round-trip (N6).
    std::string CreateTextureFromRGBABytes(const uint8_t* data, int width, int height);

    // Load image from file (returns texture ID and dimensions)
    std::string LoadImageFromFile(const std::string& path, int& outWidth, int& outHeight);
    // An image file's size from its header, no decode (IRenderer::ProbeImageSize).
    bool ProbeImageSize(const std::string& path, int& outWidth, int& outHeight) const;

    // Load image from in-memory PNG/JPEG bytes (returns texture ID and dimensions).
    // Used by JS callers that have the bytes in hand (e.g. asset extracted from
    // .mage BlobStore) and want to avoid round-tripping through a temp file.
    std::string LoadImageFromData(const uint8_t* data, size_t length, int& outWidth, int& outHeight);

    // Decode PNG/JPEG `data` on the CALLING thread, with no GPU work: the
    // decode LoadImageFromData uploads, as premultiplied RGBA8 rows on every
    // platform (IRenderer::DecodesToBGRA swizzled back), tightly packed. Safe
    // from any thread. Invalid (empty) on failure.
    DecodedImage DecodeImageFromData(const uint8_t* data, size_t length) const;

    // Decode a multi-frame image (animated GIF / WebP / APNG) and register
    // one texture per frame (caller owns each id's release). Returns the
    // frames in order with their display delays; empty when the platform
    // decoder is absent (Windows: WIC port pending) or the data is not an
    // image. outWidth/outHeight carry the FIRST frame's dims.
    struct AnimatedTextureFrame { std::string textureId; double delayMs; };
    std::vector<AnimatedTextureFrame> LoadAnimatedImageFromData(
        const uint8_t* data, size_t length, int maxFrames, int& outWidth, int& outHeight);

    // Async deduped decode (AGR P4.4b, #319): decode PNG/JPEG `data` OFF the
    // main thread (on `taskQueue`'s workers) and upload on the main thread, so
    // document open on a paint-heavy doc keeps each Image node's decode and
    // upload off the frame budget.
    //
    // `cacheKey` (typically the assetRef) drives two dedup layers, so the same
    // asset is never decoded twice (audit B12):
    //   - Decode cache: a key decoded recently and still resident answers this
    //     frame with the cached id. Bounded LRU; each entry holds one retain,
    //     released on eviction, and pictures only the cache still holds stay
    //     under a byte limit (TrimIdleDecodes).
    //   - In-flight coalescing: a call for a key already decoding attaches to it.
    // An empty `cacheKey` skips both. Both key on `cacheKey` AND a hash of
    // `data`: a name outlives its bytes (a re-saved canvas keeps
    // `canvas-<node>-<layer>.png`), so the name alone would serve the old image
    // (#753).
    //
    // `onDone(textureId, width, height)` runs on the MAIN thread: on success a
    // non-empty id the caller owns one reference to (ReleaseTexture), on failure
    // "" and 0 x 0.
    //
    // Main thread only (the cache and in-flight maps are not locked; submit and
    // completion both run on main).
    void LoadImageFromDataAsyncCached(
        const std::string& cacheKey,
        std::vector<uint8_t> data,
        TaskQueue& taskQueue,
        std::function<void(const std::string& textureId, int width, int height)> onDone);

    // The same cache and coalescing for bytes the WORKER fetches (an asset
    // still in its document is read there, not on the
    // main thread). `contentKey` must name the bytes `read` returns, not
    // only the asset (an asset's hash with its name). `read` runs on the
    // worker, at most once per miss; empty bytes fail the load. Main thread.
    void LoadImageAsyncCached(
        const std::string& contentKey,
        std::function<std::vector<uint8_t>()> read,
        TaskQueue& taskQueue,
        std::function<void(const std::string& textureId, int width, int height)> onDone);

    // The same worker read and decode with no cache and no coalescing: the
    // caller holds the only reference. For a picture copied out and let go
    // (a Flipbook frame into its canvas), which the cache would keep alive.
    // Main thread.
    void LoadImageAsync(
        std::function<std::vector<uint8_t>()> read,
        TaskQueue& taskQueue,
        std::function<void(const std::string& textureId, int width, int height)> onDone);

    bool ApplyChannelSplit(const std::string& textureId,
                           std::string& rOut, std::string& gOut, std::string& bOut, std::string& aOut);
    // Scatter: compose N stamps into a fresh image + ID buffer. Returns
    // true on success and fills out the two registered texture ids.
    // `instanceData` is a flat array, 16 floats per instance (IRenderer).
    // An empty maskTextureId means no mask; an empty angleTextureId (or mode
    // 0) no angle map (IRenderer::ScatterAngleMap). atlasCols x atlasRows
    // cells of the stamp, 1 x 1 the whole stamp (IRenderer::ScatterAtlas).
    // `place`: the mask picks where copies land (ScatterPlace).
    bool ApplyScatter(const std::string& stampTextureId,
                      int outWidth, int outHeight,
                      const float* instanceData, int instanceCount,
                      const Color& bgColor, int blendMode,
                      bool wrap, const std::string& maskTextureId,
                      const std::string& angleTextureId, int angleMode, float angleTurn,
                      int atlasCols, int atlasRows, const ScatterPlace& place,
                      std::string& imageIdOut, std::string& idIdOut);
    bool ApplyParticles(int outWidth, int outHeight,
                        const float* particleData, int particleCount,
                        int shapeType, const Color& color, const Color& bgColor,
                        int blendMode,
                        std::string& imageIdOut, std::string& idIdOut);

    // Brush painting operations
    std::string CreateBlankTexture(int width, int height, float r, float g, float b, float a);

    /** As CreateBlankTexture but RGBA16F (#574 Phase B). Returns "" if the
     *  backend cannot provide one, so callers must fall back explicitly. */
    std::string CreateBlankTextureF16(int width, int height, float r, float g, float b, float a);
    std::string CopyTexture(const std::string& textureId);
    void ClearTexture(const std::string& textureId, float r, float g, float b, float a);
    // Per-key region stats over an RGB-keyed ID map (#503). Returns false on
    // overflow/unsupported — callers fall back to their CPU path.
    bool ComputeKeyStats(const std::string& textureId,
                         std::vector<IRenderer::KeyStatsEntry>& outStats);

    // 256-bin histogram (#508). channel: 0 = luma, 1/2/3 = R/G/B (straight
    // color; transparent pixels skipped). Returns false on failure.
    bool ComputeHistogram(const std::string& textureId, int channel,
                          std::vector<uint32_t>& outBins);

    // ComputeHistogram's bins on a later frame (#1308; the caller waits for
    // the GPU only where the renderer's Begin does, Metal's on purpose).
    // Requests are per owner (a pipeline) and key: a new one for the key
    // supersedes the last, which then never lands. At most one pass per key
    // is in flight: a newer request waits, unencoded, until it lands, so a
    // drag that asks faster than the GPU answers queues no work that nobody
    // sees; a pass already done is superseded at once. TickHistograms
    // hands each owner's sink everything of its that landed this frame in one
    // call, so a caller pays one crossing (and one render) per frame, not one
    // per result. A result for a texture released before it landed is
    // dropped, not delivered; ok is false when the pass could not run. Main
    // thread only.
    struct HistogramLanding {
        std::string key;
        std::vector<uint32_t> bins;   // 256 counts when ok
        bool ok = false;
    };
    using HistogramSink = std::function<void(std::vector<HistogramLanding>& landed)>;
    void SetHistogramSink(const std::string& owner, HistogramSink sink);
    void RequestHistogram(const std::string& owner, const std::string& key,
                          const std::string& textureId, int channel);
    void CancelHistogram(const std::string& owner, const std::string& key);
    // Every request of the owner, and its sink (the owner going away).
    void ReleaseHistogramOwner(const std::string& owner);
    // Once per frame (App::Update): delivers what has landed.
    void TickHistograms();
    bool HasPendingHistograms() const;
    // Passes encoded since start: a request made while its key's pass is in
    // flight waits unencoded, and only the newest waiting one is encoded.
    uint64_t HistogramPassesBegun() const { return _histogramPassesBegun; }

    // Extract dominant colors from a texture using k-means in OKLCH space.
    // Combines GPU resize+readback (one stall) with native k-means clustering.
    struct PaletteColor { float r,g,b,a; float weight; float lightness, chroma, hue; };
    std::vector<PaletteColor> ExtractColorPalette(
        const std::string& textureId, int downsampleSize, int k,
        bool ignoreTransparent, int sortMode);
    // ExtractColorPalette's k-means over its downsample's premultiplied RGBA8
    // pixels. Any thread: no renderer, no registry state.
    static std::vector<PaletteColor> PaletteFromPixels(const uint8_t* rgba, int pixelCount, int k,
                                                       bool ignoreTransparent, int sortMode);
    // ExtractColorPalette's downsample without the wait (#1307): the same
    // resize, with the copy queued behind it (BeginReadback), so the call
    // never blocks on the GPU work ahead of it. `done` runs on the main
    // thread, from TickReadbacks once the copy lands, with size x size
    // premultiplied RGBA8 pixels (the bytes ResizeAndReadTexture gives), or
    // ok false. A source the copy cannot queue (a float texture) reads
    // synchronously, and `done` runs before this returns. Main thread only.
    using DownsampleDone = std::function<void(bool ok, std::vector<uint8_t>& rgba)>;
    void RequestDownsample(const std::string& textureId, int size, DownsampleDone done);
    // Flood Fill to Position / BBox Size / Gradient on the GPU (#1306):
    // IRenderer::ApplyKeyRegions on textureId. `done` gets the output's id; or
    // "" and overflow true when there were more regions than the table holds
    // (the output is released, never shown); or "" on failure. wait: the
    // verdict is read at once and `done` runs before this returns (a pass
    // answering a read that leaves the board). Otherwise its copy is queued
    // and `done` runs from TickReadbacks on a later frame, the output's id
    // registered meanwhile. Main thread only.
    using KeyRegionsDone = std::function<void(const std::string& id, bool overflow)>;
    void ApplyKeyRegions(const std::string& textureId, int mode, uint32_t gradientSeed, bool wait,
                         KeyRegionsDone done);

    // Custom shader compilation and execution
    // Returns { textureId, error } — textureId is empty on compile error
    struct ShaderCompileResult {
        std::string textureId;
        std::string error;
    };
    ShaderCompileResult CompileAndRunShader(const std::string& source,
                                            const std::string& inputTextureId,
                                            int width, int height,
                                            float paramX, float paramY,
                                            float paramZ, float paramW,
                                            const std::vector<std::string>& additionalTextureIds = {},
                                            const std::vector<float>& userUniforms = {},
                                            IRenderer::ShaderOutputFormat outputFormat = IRenderer::ShaderOutputFormat::RGBA8);

    // SDF Shape generation - returns two texture IDs (sdf + colored image)
    // Returns true on success, false on failure
    bool CreateSDFShapeTexture(int width, int height, int shapeType,
                               float size, float edgeBand, float rotation,
                               float offsetX, float offsetY,
                               float paramA, float paramB, float paramC, float paramD,
                               const Color& fillColor, const Color& edgeColor, const Color& bgColor,
                               std::string& sdfIdOut, std::string& imageIdOut,
                               bool float32 = false,    // the image at RGBA32F (Bit Depth 32)
                               bool stretch = false);   // per-axis shape space (old boards, #1213)

private:
    std::string GenerateId();
    // GetTexture for a write target: reports the write (_onContentChanged).
    void* WriteTarget(const std::string& id);
    // Each input's handle and size, under one lock; false when a required one
    // names no texture.
    bool Resolve(const std::vector<Input>& inputIds, std::vector<void*>& textures,
                 std::vector<std::pair<int, int>>& sizes) const;
    std::function<void()> _onContentChanged;
    std::atomic<uint64_t> _membershipGeneration{0};

    IRenderer* _renderer;
    mutable std::mutex _mutex;
    std::unordered_map<std::string, TextureEntry> _textures;
    std::atomic<uint64_t> _nextId{1};

    // Copies in flight, oldest first. `owned`: a renderer texture the entry
    // releases when it lands or the registry goes (QueueReadback's). Main
    // thread only.
    struct PendingReadback {
        uint64_t ticket = 0;
        ReadbackDone done;
        void* owned = nullptr;
    };
    std::vector<PendingReadback> _readbacks;

    // Async-decode dedup state (AGR P4.4b, #319)
    // Main-thread only (see LoadImageFromDataAsyncCached). Not guarded by
    // _mutex — holding it while calling Retain/ReleaseTexture (which lock
    // _mutex) would self-deadlock, and all access is on the main thread.
    // The LRU and its entries live in TextureRegistry.cpp, so <list> stays
    // out of the 50-odd files that include this one (#926 A14).
    struct DecodeCache;
    std::unique_ptr<DecodeCache> _decode;

    // RequestHistogram's requests (#1308), keyed by owner, 0x1f, key; the
    // sinks by owner. Main thread only.
    struct HistogramRequest {
        std::string owner, key, textureId;
        uint64_t ticket = 0;   // 0: the pass could not start; lands not ok
        // A request made while this one's pass is in flight: not encoded
        // until that pass lands (whose result is then dropped), and replaced
        // by any newer one meanwhile.
        bool hasNext = false;
        std::string nextTextureId;
        int nextChannel = 0;
    };
    uint64_t BeginHistogramPass(const std::string& textureId, int channel);
    uint64_t _histogramPassesBegun = 0;
    std::unordered_map<std::string, HistogramRequest> _histogramRequests;
    std::unordered_map<std::string, HistogramSink> _histogramSinks;

    // RequestDownsample's and ApplyKeyRegions' copy (#1307, #1306): queues
    // the copy of `texture` (a renderer handle) for TickReadbacks, which
    // calls `done` with its packed pixels and releases it. False when the
    // copy cannot queue: nothing is taken, and the caller reads it itself.
    bool QueueReadback(void* texture, int width, int height, DownsampleDone& done);

    // Insert a freshly-registered texture (refCount == 1, that one ref is
    // adopted as the cache's hold) under `key`, evicting LRU tail if over
    // cap. Main thread only.
    void InsertDecodeCacheEntry(const std::string& key, const std::string& textureId, int width, int height);

    // Lets the least recent pictures go that only the decode cache holds, past
    // its byte limit. TickReadbacks calls it after any release that may have
    // left one so (`_maybeIdle`, set from any thread). Main thread only.
    void TrimIdleDecodes();
    std::atomic<bool> _maybeIdle{false};
};

} // namespace magerie
