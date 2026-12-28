#pragma once

// Canvas: the native canvas model for one Image node, reached from JS as
// `magerie.canvas.*`. Design and history: src/core/canvas/README.md.
//
// One Canvas per Image node. Owns its layers, brush engine state,
// paint history, and selection-mask binding. Composited output is
// exposed as a GPU texture id that the renderer / pipeline consume.
//
// Threading: all public methods are main-thread.
//
// Ownership: `CanvasRegistry` (owned by App) holds the
// std::unique_ptr. JS receives an opaque handle (std::string) and
// never owns the underlying object directly. Handles survive JS hot
// reload — the registry outlives the QuickJS VM. Subgraph-instance
// Image nodes share their source canvas via `instanceOf` redirect
// inside `CanvasRegistry::Get`.
//
// Lasso state is a separate native object (`LassoState`, forward-
// declared below) owned by App alongside `CanvasRegistry`. Canvas
// holds a ref on the mask texture it is given via `SetSelectionMask`.

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

class BlobStore;
class ContentFolder;
class TimelapseSegments;
class IRenderer;
class TaskQueue;
class TextureRegistry;
struct CanvasImpl;
class HistoryStore;
// Forward declarations for cross-cutting native objects. Lives in
// `src/core/canvas/LassoState.h` (N5) and is owned by App, not by any
// individual Canvas.
class LassoState;

// Identifier types. Strings to match the existing texture/asset
// handle pattern that JS already consumes. Hashed to ints internally.
using CanvasId = std::string;
using LayerId  = std::string;

// Mirror of the JS-side `BlendMode` union in `node-types/types/index.ts`;
// numeric values must align with `IRenderer.h`'s enum.
//
// `Erase`, `Smudge`, and `Clone` are brush-only modes — they don't
// appear on layer blend mode pickers, but a brush stroke can target
// them. Erase composites the strokeLayer onto the canvas as an alpha
// subtraction; Smudge bypasses the composite entirely (strokeLayer
// IS painted in place over the canvas copy — see N2c-advanced
// smudge path). Clone is Smudge-shaped (in-place on a layer copy) but
// each pixel samples the pre-stroke snapshot at a fixed offset, so it
// never feeds back.
enum class BlendMode : uint8_t {
    Normal = 0, Multiply, Screen, Overlay, Add, Subtract,
    SoftLight, HardLight, ColorDodge, ColorBurn,
    Darken, Lighten, Difference, Exclusion,
    Hue, Saturation, Color, Luminosity,
    VividLight, LinearLight, PinLight, LinearBurn,
    Erase, Smudge, Clone, Heal,
};
// Keep equal to the number of BlendMode values: StrokeModes.h's per-mode
// declarations (kModeDabAccess) are checked against it at compile time.
inline constexpr size_t kBlendModeCount = static_cast<size_t>(BlendMode::Heal) + 1;

// Per-layer state. Mirrors the JS `Layer` interface in
// `js/src/node-types/types/index.ts` and serializes 1:1 into `.mage`.
struct LayerProps {
    std::string name;
    bool        visible      = true;
    float       opacity      = 1.0f;
    BlendMode   blendMode    = BlendMode::Normal;
    bool        locked       = false;
    bool        alphaLock    = false;
    bool        clippingMask = false;
    // A guide (the 3D editor's UV Layout): in the composite the board shows,
    // never in OutputTextureId, as the JS executor leaves it out of the output.
    bool        guide        = false;
    // If set, references the subgraph node used as a per-layer
    // filter (mirrors `Layer.filterNodeId` JS-side).
    std::optional<std::string> filterNodeId;
};

// Brush settings handed to BeginStroke. Immutable for the stroke's
// lifetime; per-dab variation flows through `DabOpts`. Mirrors the
// fields the renderer-side `BrushStamp` / `BrushStampTextured`
// primitives consume; pressure dynamics, jitter, scatter, and falloff
// are resolved JS-side (the existing `StrokeCoordinator` does this)
// and folded into the per-dab `radius` / `opacity` / `rotation`.
struct StrokeOpts {
    // Texture id of the brush shape, or empty for the default round
    // brush. Resolved JS-side from the brush node / preset.
    std::string brushShapeTextureId;

    // Per-stroke base values. `size`, `flow`, `spacing` are
    // informational at the native level — JS folds them into each
    // dab's resolved opacity/radius. `opacity` scales the
    // strokeLayer→layer composite at CommitStroke; Glaze modes
    // gain their single-stroke flatness from this multiplier.
    float       size            = 12.0f;
    float       opacity         = 1.0f;
    float       flow            = 1.0f;
    float       spacing         = 0.1f;

    // Stamp-level settings — native uses each one directly.
    float       hardness        = 0.5f;
    BlendMode   blendMode       = BlendMode::Normal;
    // BrushRenderingMode int: 0=lightGlaze, 1=uniformGlaze,
    // 2=intenseGlaze, 3=heavyGlaze, 4=uniformBlending, 5=intenseBlending.
    int         renderingMode   = 0;

    // Clone stamp offset (canvas pixels). For Clone mode each pixel's
    // source is sampled from the pre-stroke snapshot at `pos - cloneOffset`.
    // Set at BeginStroke from the JS alt-click source anchor; ignored by
    // every other mode.
    float       cloneOffsetX    = 0.0f;
    float       cloneOffsetY    = 0.0f;
    // Healing brush: when true, the commit replaces the tone-matched (Tier A)
    // result inside the stroke bbox with a true Poisson gradient-domain blend
    // (Tier B, #340). Only meaningful for Heal mode. Default false (opt-in).
    bool        healSeamless    = false;

    // Shape squash + mirror. Honored only by the textured-stamp path;
    // the procedural round brush ignores them (a circle is symmetric).
    //   roundness: 0..1, 1 = circle. Squashes the dab's minor axis (in
    //              its rotated local frame) into an ellipse.
    //   flipX/flipY: mirror the shape texture on its local axis.
    float       roundness       = 1.0f;
    bool        flipX           = false;
    bool        flipY           = false;

    // The Pixel brush (docs/brush-pixel.md): 0 = the antialiased stamp,
    // 1 = round, 2 = square. Dab() walks the dabs onto the pixel grid
    // (PixelStepper.h) and the round stamp's coverage is binary. Honored by
    // the stamp-and-composite strokes; the path-dependent modes ignore it.
    int         aliasedShape    = 0;

    // Color in linear RGBA, 0..1.
    float       r = 0, g = 0, b = 0, a = 1;

    // Grain — paper texture modulating dab alpha. grainMode: 0=moving
    // (UV moves with stamps), 1=texturized (UV pinned to canvas).
    std::string grainTextureId;
    int         grainMode       = 1;
    float       grainDepth      = 0.5f;
    float       grainScale      = 1.0f;
    // Seeds a Moving grain stroke's sampling offset (the stroke id's hash),
    // so a stroke lands on the same grain in any canvas's history: a take's
    // replay paints on a canvas fresh from the file. Without one, the
    // canvas's own sequence advances per stroke.
    bool        hasGrainSeed    = false;
    uint32_t    grainSeed       = 0;
    float       grade           = 0.0f;
    // Grain application: 0 = multiply (soft alpha modulation, wet media),
    // 1 = height/stencil (dry media: opaque paint through a pressure-cut
    // grain height field; crossing strokes can't darken). See IRenderer.h.
    int         grainApply      = 0;
    // Grain-detail mip bias, both grain modes: 0..1 maps to 0..-2 mips of
    // grain sharpening in sampleGrainLod (0.5 = the tuned -1 default).
    float       grainDetail     = 0.5f;
    // Pressure-crush floor for height mode: effective grain depth slides
    // from grainDepth to this over the TOP ~30% of the pressure range, so
    // hard presses reach solid while light/mid marks keep the full tooth.
    // -1 (default) = follow grainDepth (no crush).
    float       grainDepthMin   = -1.0f;
    // Moving grain only: 0 = pinned to the canvas, 1 = to the dab (smears
    // along the stroke). See IRenderer.h.
    float       grainMovement   = 0.0f;

    // Intra-stroke buildup rate (0..1, Glaze stroke-layer modes). 0 =
    // classic flat Glaze; >0 lets repeated passes over the same spot
    // fill grain / tip-texture holes toward the dab envelope (#552).
    // Passed to the stamp only on a dab's FINAL fire (DabOpts::finalFire)
    // so catch-up re-stamping stays idempotent.
    float       buildup         = 0.0f;

    // Alpha lock — when set, the stroke is constrained to where the
    // layer was non-transparent at stroke start. At CommitStroke the
    // composite re-applies the snapshot's alpha mask so paint can't
    // expand beyond the original opaque region.
    bool        alphaLock       = false;

    // Wet Mix (Brush node). Dilution, Charge and Wetness Jitter are pure
    // per-dab maths owned by JS (`StrokeCoordinator` + `resolveWetMix`):
    // for a wet stroke they arrive per dab as DabOpts::wetDeposit, for a
    // dry stroke they are folded into DabOpts::opacity. Native only needs
    // the two stroke-level switches that pick the WET PATH:
    //   pull:        0..1 drag strength (DabOpts::wetPull overrides per dab)
    //   wetMixBlur:  0..1 per-stamp soften of the paint under the footprint
    // Either > 0 routes the stroke through BrushStampWet: the stroke paints
    // IN PLACE on a copy of the layer (like Smudge) so the drag carries the
    // stroke's own paint, and commits by replace. See docs/archive/design/wet-mix-design.md.
    float       pull            = 0.0f;
    float       wetMixBlur      = 0.0f;

    // Wash blur — Gaussian blur of the underlying layer beneath the
    // stroke at CommitStroke. Sigma = 5 + wetBlur * 40 (matches the
    // JS BrushEngine). 0 = no blur. Not applied on the wet path.
    float       wetBlur         = 0.0f;

    // Edge effects, applied to the strokeLayer at CommitStroke
    // before the composite onto the layer.
    //   wetEdges:           alpha redistribution to stroke perimeter.
    //   burntEdges:         darkening at stroke-overlap boundaries.
    //   burntEdgesBlendMode 0=multiply, 1=colorBurn, 2=linearBurn.
    float       wetEdges            = 0.0f;
    float       burntEdges          = 0.0f;
    int         burntEdgesBlendMode = 0;
};

// Per-dab input. All values are RESOLVED — JS-side StrokeCoordinator
// folds pressure dynamics, jitter, scatter, falloff, and flow into
// `radius` and `opacity` before invocation. Native does no curve
// math; it just stamps with what's handed in.
struct DabOpts {
    // Canvas-pixel coordinates (origin top-left, 0..width / 0..height).
    float worldX   = 0;
    float worldY   = 0;
    // Resolved radius in canvas pixels (size/2 after dynamics+jitter).
    float radius   = 6.0f;
    // Resolved per-dab opacity 0..1.
    float opacity  = 1.0f;
    // Rotation in radians. Only meaningful for textured stamps; round
    // brush ignores it.
    float rotation = 0.0f;
    // Times StrokeOpts::roundness: the tilt oval. Textured stamps only.
    float roundness = 1.0f;
    // FINAL fire of this dab? The width catch-up (taper) re-stamps a
    // growing dab several times; only the last stamp may deposit the
    // stroke's buildup term (StrokeOpts::buildup) or the accumulation
    // would compound per re-stamp and break idempotency. JS sets this
    // false for growth re-stamps, true otherwise.
    bool  finalFire = true;
    // Wet-mix terms (only read on the wet path, see StrokeOpts::pull).
    //   wetPull:       0..1 drag strength; < 0 = use StrokeOpts::pull.
    //   wetDeposit:    0..1 fraction of fresh paint (dilution x charge).
    //   wetBlurRadius: soften radius in px; < 0 = derive from
    //                  StrokeOpts::wetMixBlur x radius.
    float wetPull       = -1.0f;
    float wetDeposit    = 1.0f;
    float wetBlurRadius = -1.0f;
};

// Result of CommitStroke. The change-set is consumed by JS to push
// an entry onto the unified ActionLog (scope `node:<canvasId>`).
struct StrokeResult {
    LayerId     layerId;
    std::string preStrokeTextureId;   // for undo restore
    std::string postStrokeTextureId;  // == the layer's current texture
    // Bounding box of touched pixels (for redraw + history dirty-flag).
    int32_t boundsX = 0, boundsY = 0, boundsW = 0, boundsH = 0;
};

class Canvas {
public:
    // Lifecycle
    //
    // Caller provides the id (production: `CanvasRegistry::CreateCanvas`
    // generates one; tests pass any unique string). Width/height are
    // the canvas's pixel dimensions; all per-layer textures are
    // allocated at this size. Renderer and texture registry are
    // borrowed — both must outlive every Canvas instance (App owns
    // them for the lifetime of the process).
    static std::unique_ptr<Canvas> Create(const CanvasId& id,
                                          uint32_t width,
                                          uint32_t height,
                                          IRenderer& renderer,
                                          TextureRegistry& textureRegistry);
    ~Canvas();

    Canvas(const Canvas&) = delete;
    Canvas& operator=(const Canvas&) = delete;
    Canvas(Canvas&& other) noexcept;
    Canvas& operator=(Canvas&& other) noexcept;

    // Identity
    CanvasId Id() const;
    uint32_t Width()  const;
    uint32_t Height() const;

    // Layers
    LayerId  AddLayer(const LayerProps& props = {});
    bool     RemoveLayer(const LayerId& id);
    // Reorder: 0 = bottom, ListLayers().size()-1 = top.
    bool     MoveLayer(const LayerId& id, size_t toIndex);
    std::vector<LayerId>     ListLayers() const;
    std::optional<LayerProps> GetLayerProps(const LayerId& id) const;
    bool     SetLayerProps(const LayerId& id, const LayerProps& props);

    LayerId  ActiveLayer() const;
    void     SetActiveLayer(const LayerId& id);

    // GPU handles for the renderer / pipeline. Texture ids are stable
    // across the lifetime of a layer; the COMPOSITE id changes when
    // any layer is repainted.
    std::string LayerTextureId(const LayerId& id) const;

    // Monotonic PIXEL-content revision for a layer (#493). -1 when the layer
    // is unknown. A stroke paints IN PLACE, so `LayerTextureId` is NOT a
    // change signal - anything asking "did these pixels change since I last
    // looked?" (the save + autosave PNG bakes) must compare this.
    int64_t LayerContentRevision(const LayerId& id) const;
    // Same revision, looked up by the layer's texture id. The bakes hold
    // texture ids (from `paintCanvasTextureId:<layer>` instance state) and
    // have no native layer id, so this is their entry point. -1 when the
    // texture is not a live layer of this canvas - callers MUST treat that as
    // "assume dirty" rather than as a comparable value.
    int64_t ContentRevisionForTexture(const std::string& textureId) const;
    std::string CompositeTextureId() const;

    // What the node outputs, live: the composite without guide layers (the
    // same id as CompositeTextureId while no guide shows). Rebuilt at most
    // once per LiveRevision, on the first ask after a change; a 3D view of
    // the mesh the picture is painted on draws it during a stroke
    // (docs/design/3d-hand-paint-workflow.md, item 1). Borrowed.
    std::string OutputTextureId() const;
    // Moves on every change to what the composite shows: each dab as it
    // lands, a commit, an undo, a layer op or prop change. A watcher compares
    // it once a frame to know the picture moved.
    uint64_t LiveRevision() const;

    // Mark the cached multi-layer composite as stale so the next
    // `CompositeTextureId()` rebuilds it. Internal mutation points
    // (layer ops, history, strokes) call this themselves; expose it for
    // `CanvasRegistry` cross-canvas ops that mutate layer pixels
    // without going through a Canvas method, and for any future caller
    // that pokes a layer texture out-of-band.
    void MarkCompositeDirty();

    // Bump a layer's content revision without recording history. The
    // revision is the #493 bake-staleness signal (texture ids are
    // stable across in-place writes and cannot answer "did the pixels
    // change"); every pixel mutation MUST move it, history-carrying or
    // not. History-free writes (`ClonePixels` with pushHistory=false)
    // call this instead of `PushPaintHistoryEntry` — skipping it lets
    // the autosave bake cache serve pre-write bytes forever (the
    // mid-float cache-poisoning bug).
    void BumpLayerContentRevision(const LayerId& layerId);

    // Per-layer display-override texture (#388, live filter Option B). When set,
    // the composite paths (`CompositeTextureId` + the per-dab live refresh)
    // blend `texId` in place of the layer's raw texture, so the native composite
    // is filter-correct mid-stroke. Pass "" to clear the override (revert to
    // the layer's filter output, else its raw texture). The id is BORROWED: JS
    // owns its lifetime (the per-frame `runFilterGraph` output during a
    // stroke); the canvas never retains/releases it. At rest a filtered layer
    // shows its SetLayerFilterTexture output instead. Marks the composite dirty and refreshes
    // it in place so a live-filter frame is visible immediately.
    void SetLayerDisplayTexture(const LayerId& id, const std::string& texId);

    // A layer filter's output (#766): the pipeline's filtered texture for a
    // layer with a layer filter, which the composite shows in place of the
    // raw layer from then on, so the canvas shows, and the timelapse
    // records, what the person sees. RETAINED by the canvas (the pipeline's
    // cache may drop its own ref at any time); "" clears it. A live stroke
    // override (SetLayerDisplayTexture) still wins while one is set; outside
    // a stroke this drops it, since this is the committed result it
    // previewed. `filterChanged` marks a filter add, edit or remove, recorded
    // as one coalesced LayerOp; otherwise the filter is catching up with the
    // layer's pixels, and the captures held for it land.
    void SetLayerFilterTexture(const LayerId& id, const std::string& texId, bool filterChanged);

    // True while a layer's filter output (SetLayerFilterTexture) is behind
    // its pixels: they changed after the output was set (#766). Before a
    // save or a close, JS runs the filter for such a layer and pushes the
    // result, so the timelapse does not end on the old output.
    bool IsLayerFilterBehind(const LayerId& id) const;

    // Dimension change (resize / crop / rotate)
    //
    // Replace the canvas dimensions AND every layer's pixels in one
    // undoable step (#333). The caller (JS image-action path) has
    // already produced one new texture per layer at `newWidth ×
    // newHeight` (a bilinear resample for resize, an anchored copy for
    // crop, a 90° rotation for rotate) via the existing `gpu.*`
    // primitives. `replacements` maps each existing layer id to that
    // new texture id. The canvas RETAINS each provided texture (the
    // caller keeps ownership of its own ref and should release it after
    // the call). Any current layer NOT listed in `replacements` is
    // reallocated to the new size cleared to transparent.
    //
    // Pushes a compound resize history entry capturing the OLD
    // dimensions + every layer's OLD texture, so `Undo()` restores both
    // the size and the pixels. Clears the redo stack (standard undo
    // invariant). Returns false on mid-stroke, bad dimensions, or no
    // layers.
    bool ResizeCanvas(uint32_t newWidth, uint32_t newHeight,
                      const std::vector<std::pair<LayerId, std::string>>& replacements);

    // Painting
    //
    // BeginStroke prepares the layer (snapshot for undo, brush state
    // cleared). Returns false if the layer is locked, the canvas is
    // mid-stroke, or the layer doesn't exist. After BeginStroke,
    // Dab() runs at gesture-rate; the call MUST end with either
    // CommitStroke or CancelStroke.
    bool BeginStroke(const LayerId& layer, const StrokeOpts& opts);
    void Dab(const DabOpts& dab);
    // Dab batch mode (#248). Between BeginDabBatch() and EndDabBatch(), Dab()
    // accumulates common-path (non-smudge, non-pull) dabs instead of stamping
    // each immediately; EndDabBatch() flushes them in ONE BrushStampBatch +
    // ONE composite. Collapses the catch-up restamp tick's per-dab GPU fan-out
    // (a command-buffer commit + composite per dab) into one of each. Smudge
    // and pull dabs still stamp immediately even inside a batch.
    void BeginDabBatch();
    void EndDabBatch();
    StrokeResult CommitStroke();
    // The Pixel brush holds its newest pixel back (PixelStepper) and stamps
    // it at the commit; this stamps it now, for a stroke whose marks are read
    // before the commit (a projected stroke's last projection). A no-op for
    // other brushes or with no stroke in flight; stamped once.
    void FlushHeldPixel();
    void CancelStroke();
    bool IsStrokeInProgress() const;
    // Tests (#1130): the in-flight stroke buffer's texels as floats (the
    // 16F buffer exactly), so a test can hold two batch splits of one
    // stroke to the same bytes before the commit rounds them to 8 bits.
    // False when no stroke is in progress. Reads only.
    bool ReadStrokeBufferForTests(std::vector<float>& out, int& width, int& height) const;

    // Tests: the rect the last CommitStroke rewrote on the layer (the
    // stroke's padded bounds; the whole canvas for a stroke without dabs or
    // under SetFullCommitForTests), and how it brought the cached composite
    // up to date: Region = refreshed that rect in place, Lazy = left it
    // dirty for the next CompositeTextureId() to rebuild in full.
    struct CommitStats {
        enum class Composite { None, Region, Lazy };
        int x = 0, y = 0, w = 0, h = 0;
        Composite composite = Composite::None;
    };
    CommitStats CommitStatsForTests() const;
    // Tests: true commits over the whole canvas and leaves the composite
    // dirty, the pre-bounds path, as the byte-exact reference. Per canvas.
    void SetFullCommitForTests(bool on);

    // Reset the in-flight stroke layer WITHOUT ending the stroke: clears
    // the accumulated dabs (and per-dab carry state: smudge prev, dirty
    // bounds, any batch still pending) while preserving the stroke-start
    // state (snapshots, pull buffer, wet-blur base, opts). The next
    // Dab()s rebuild the stroke from scratch; CommitStroke then
    // composites the new strokeLayer. Used by end-taper (re-stamp the
    // buffered stroke with the trailing envelope on lift) and QuickShape
    // (swap freehand for the snapped shape). No-op when no stroke is in
    // progress.
    //
    // The live preview is refreshed over the removed ink's bounds, so a
    // re-stamp that lands SOMEWHERE ELSE does not leave the old stamp on
    // screen (Dab()'s own composite refresh only covers its footprint).
    void ClearStrokeLayer();

    // A projected stroke (painting on a 3D model, docs/design/3d-paint-on-
    // model.md): the in-flight stroke buffer becomes a copy of `textureId`,
    // a texture at the canvas's size that a projection pass wrote from a
    // stroke painted elsewhere, and the live preview refreshes over `rects`
    // ((x0, y0, x1, y1) in canvas pixels, the region the stroke has reached).
    // Each rect joins the stroke's bounds and undo tiles, so the commit, the
    // undo entry and the paint history see an ordinary stroke. False with no
    // stroke in flight, or one that paints in place (smudge, clone, heal,
    // wet), whose buffer is the layer's own pixels.
    bool SetStrokeLayer(const std::string& textureId, const std::vector<float>& rects);
    // The in-flight stroke buffer, "" with no stroke: what a projected
    // stroke reads from the canvas its dabs land on. Borrowed: it is
    // replaced or released by the canvas.
    std::string StrokeLayerTextureId() const;

    // Offscreen batch render (preview / thumbnail path)
    //
    // Stateless one-shot render of a resolved dab list into `layer`.
    // Equivalent to `BeginStroke` + N × `Dab` + `CommitStroke`, but:
    //   - no `preStrokeSnapshot` / `alphaLockSnapshot` allocation
    //     (caller doesn't want undo on the preview canvas);
    //   - no paint-history push (no entry on undo/redo stacks);
    //   - no per-dab `LivePreviewComposite` (the caller only needs
    //     the final pixels, not per-frame feedback);
    //   - dabs flow through the renderer's batched primitive
    //     (`BrushStampBatch` / `BrushStampTexturedBatch`) so the
    //     entire stroke is one command-buffer submission instead of
    //     one per dab.
    //
    // Wet-edges, burnt-edges, wet-blur, and alphaLock are applied
    // via the same orchestration as `CommitStroke` (shared helper)
    // so preview pixels match interactive-stroke pixels for the same
    // settings + path.
    //
    // Returns false if the layer is missing/locked, the canvas is
    // mid-stroke, or a required GPU allocation fails.
    //
    // Caller still seeds the layer (e.g. via `gpu.blitTexture`) before
    // calling — the stroke composites onto whatever pixels are there.
    bool RenderDabs(const LayerId& layer,
                    const std::vector<DabOpts>& dabs,
                    const StrokeOpts& opts);

    // History (per-canvas, scoped to `node:<canvasId>`)
    bool   Undo();
    bool   Redo();
    size_t HistoryCursor() const;  // 0 .. HistorySize()
    size_t HistorySize() const;
    // Total snapshot bytes across both stacks, wherever the tiers hold
    // them (the GPU size of each entry). Feeds the history-size UI (#458).
    size_t HistoryByteSize() const;
    void   ClearHistory();

    // Entry identity (#766). Every history entry gets a serial at push that
    // it keeps through undo / redo / seek. HistoryTopSerial() is the newest
    // undo entry's (0 when the undo stack is empty): a caller reads it right
    // after an edit pushes, to name the entries that edit owns.
    // DiscardHistoryThrough(s) drops every undo entry whose serial is <= s
    // (always a prefix: the oldest) and returns how many; entries already
    // gone are skipped, so it never trims past what the caller owns.
    // HistoryDroppedForMemory() counts undo entries the byte budget trimmed.
    uint64_t HistoryTopSerial() const;
    size_t   DiscardHistoryThrough(uint64_t serial);
    size_t   HistoryDroppedForMemory() const;

    // History tiers (#766; HistoryStore.h has the design)
    // The registry's HistoryStore moves this canvas's entries between the
    // GPU, encoded memory and the session spill file, oldest first by a
    // process-wide use stamp, and drops the oldest undo steps past the
    // disk budget (counted in HistoryDroppedForMemory). Undo / redo /
    // seek / RenderHistoryFrame bring an entry back to the GPU on use.
    struct HistoryTierUsage {
        uint64_t gpuBytes = 0, memoryBytes = 0, diskBytes = 0;
        uint64_t copyingBytes = 0;         // on the GPU still, its copy queued (#920)
        uint64_t resizeBytes = 0;          // resize entries: never leave the GPU
        uint64_t pendingEncodeBytes = 0;   // read back, encode still on the lane
        uint64_t oldestGpuStamp    = UINT64_MAX;   // next to move to memory
        uint64_t oldestMemoryStamp = UINT64_MAX;   // next to spill to disk
        uint64_t oldestUndoStamp   = UINT64_MAX;   // next to drop
    };
    HistoryTierUsage HistoryTiers() const;
    // Queue a GPU copy of the oldest entry on the GPU that is not on its way
    // already (#920); the entry keeps its texture until the copy lands.
    // False when there is none, or the renderer cannot copy it (it is then
    // left to DemoteOldestHistoryEntry).
    bool QueueOldestHistoryCopy();
    // Land the queued copies that are done (`wait`: every one, waiting on the
    // GPU). An entry still holding the copied texture lets it go and keeps
    // the copy's pixels until the store encodes them. True when one landed.
    bool LandHistoryCopies(HistoryStore& store, bool wait, bool inlineEncode);
    bool HasHistoryCopies() const;
    // Read the oldest entry on the GPU back synchronously: Settle, and the
    // drain for one the renderer cannot copy. Never from a commit.
    bool DemoteOldestHistoryEntry(HistoryStore& store, bool inlineEncode);
    bool SpillOldestHistoryEntry(HistoryStore& store, bool inlineWrite);
    bool DropOldestHistoryEntry();
    void FinishPendingHistoryEncodes();   // inline, for HistoryStore::Settle
    void SetHistoryStore(HistoryStore* store);

    // Random-access scrub. Equivalent to looping Undo()/Redo() until
    // HistoryCursor() == target, but does only one CopyTexture (of
    // the current layer at the seek start) + one layer restore
    // regardless of |delta|. Intermediate snapshots are pointer-
    // shifted between undoStack/redoStack rather than re-applied.
    // No-op (returns true) if target == HistoryCursor(). Returns
    // false when target is out of range [0..HistorySize()] or a
    // stroke is in progress.
    bool   SeekHistory(size_t target);

    // Read-only history-frame reconstruction (#458 Phase 0). Composites
    // the canvas as it looked at history cursor `target` into a canvas-
    // owned scratch texture and returns its id — WITHOUT moving the
    // cursor or mutating the stacks / layer textures. Powers the
    // scrubber's non-destructive preview and the Timelapse node's bake.
    //
    // Semantics: historical pixels under CURRENT layer props
    // (visibility / opacity / blend / order); raw layer textures (no
    // #388 display overrides); layers that did not exist at `target`
    // (no snapshot in a crossed resize entry) are skipped. The returned
    // texture is owned by the canvas, reused across calls (recomposited
    // in place when dims match, so the id is stable for display
    // binding), and released with the canvas — callers must not release
    // it and must not hold it across a canvas resize.
    //
    // Cost: one CopyTexture per layer touched in (target..cursor] plus
    // one bbox restore per entry in range plus one composite. Returns
    // "" when target > HistorySize(), mid-stroke, or on GPU allocation
    // failure. Rendering EVERY state this way replays ~depth^2 / 2
    // entries (and decodes an off-GPU entry on every replay): a caller
    // stepping through many states in order uses the history walk below.
    std::string RenderHistoryFrame(size_t target);

    // One-pass history walk (#766 P2-3): RenderHistoryFrame for targets
    // visited in non-decreasing order, in O(depth) restores in total.
    //
    // BeginHistoryWalk replays the undo stack ONCE, from the cursor down
    // to state 0, into per-layer scratch copies, and before each restore
    // keeps the pixels it overwrites as a patch in the entry's own shape
    // (tiles / crop rect / whole layer; a resize step keeps the whole
    // reconstruction it leaves). HistoryWalkFrame(target) then climbs to
    // `target`: one patch per state below the cursor, one redo entry per
    // state above it, and composites exactly as RenderHistoryFrame does
    // (same pixels, same semantics: current layer props, raw textures,
    // layers missing past a crossed resize skipped) into a walk-owned
    // texture. Like RenderHistoryFrame it is read-only: the stacks, the
    // cursor, the live layers and every entry's tier stay as they were.
    //
    // Patches are GPU textures, except that a patch of an entry the tiers
    // moved off the GPU, and every patch past a 64 MB GPU cap, is read back
    // and encoded in memory. Everything
    // the walk holds (scratch, patches, the frame texture, whose id is
    // valid until the walk ends) is freed by EndHistoryWalk, by any
    // history mutation (push, undo, redo, seek, clear, discard, drop), and
    // with the canvas.
    //
    // BeginHistoryWalk returns false mid-stroke or on GPU allocation
    // failure (no walk is left open). HistoryWalkFrame returns "" — the
    // caller renders that state with RenderHistoryFrame instead — when no
    // walk is open, mid-stroke, when target < the last walk target or
    // target > HistorySize(), when the history or a live layer's pixels
    // changed since Begin (the walk then ends), or on GPU failure.
    bool        BeginHistoryWalk();
    std::string HistoryWalkFrame(size_t target);
    void        EndHistoryWalk();
    // Tests: a hash of both stacks, entry by entry (serial, layer, shape,
    // tier, pixels wherever the tiers hold them). Reads only.
    std::string HistoryFingerprintForTests() const;

    // Push a paint-history entry. Used by CommitStroke internally and
    // by `CanvasRegistry::ClonePixels` for cross-
    // canvas operations that need to record an undoable step. The
    // caller transfers ownership of `snapshotTextureId` to the
    // canvas — don't release it after the call. Clears the redo
    // stack (standard undo invariant) and evicts the oldest entry if
    // the per-canvas cap is exceeded.
    void PushPaintHistoryEntry(const LayerId& layerId,
                               std::string snapshotTextureId,
                               int32_t boundsX, int32_t boundsY,
                               int32_t boundsW, int32_t boundsH);

    // Tiled snapshots (#766). A stroke's entry can hold only the tiles it
    // touched instead of its whole bbox: `atlasTextureId` packs the
    // pre-edit pixels of `tiles` (layer-space rects, each at most
    // kHistoryTileSize square, clipped to the canvas) row-major,
    // `atlasCols` per row; bounds* is their union. Undo, redo, seek and
    // RenderHistoryFrame restore exactly those rects.
    static constexpr int kHistoryTileSize = 128;
    struct HistoryTileRect { int32_t x = 0, y = 0, w = 0, h = 0; };
    void PushPaintHistoryEntry(const LayerId& layerId,
                               std::string atlasTextureId,
                               int32_t boundsX, int32_t boundsY,
                               int32_t boundsW, int32_t boundsH,
                               std::vector<HistoryTileRect> tiles,
                               int32_t atlasCols);

    // Timelapse recording (#458 Phase 2 / #461)
    // Append-only composite-space event log covering the WHOLE session
    // (unlike the byte/depth-capped undo stack). Opt-in per canvas: the
    // JS paint-session layer arms recording for Image-node sessions;
    // scratch/preview canvases never pay. The Base frame is captured
    // lazily at the first mutation's entry (EnsureTimelapseBase), so
    // arming before bootstrap pixels land is safe. Contract details in
    // CanvasRecorder.h.
    void StartTimelapseRecording();
    void StopTimelapseRecording();
    bool IsTimelapseRecording() const;
    // True while mutations made since the last stop are missing from the
    // log (the bake + UI fall back to the undo stack until the next
    // Start() bridges the gap).
    bool IsTimelapseStale() const;
    // Monotonic content revision (bumps on append/purge/load): the save
    // flow's dirty gate + the UI's refresh key.
    uint64_t TimelapseRevision() const;
    // Materialize one queued timelapse capture (readback + PNG encode).
    // Called from App::Update via CanvasRegistry. While any stroke is in
    // flight the registry passes a small `maxArea` so only a small front
    // patch materializes (#554 D5); see CanvasRecorder.h's deferred-
    // capture rules (#488 P2b). Returns true when a patch materialized.
    bool DrainOneTimelapseCapture(size_t maxArea = SIZE_MAX);
    // A capture still on its way into the log (queued crop, readback on
    // the GPU, encode on the worker). #766.
    bool HasPendingTimelapseWork() const;
    // Dab capture (#554 Phase C, "record brush motion")
    // Opt-in per session (params.timelapseDabRecording, default OFF);
    // requires recording itself to be on. While armed, BeginStroke
    // founds the Base at entry and TickTimelapseDabCapture (once per app
    // frame via CanvasRegistry, ONLY during an in-flight stroke) records
    // frame-paced DabDelta patches over the dirty union of composited
    // dab footprints. Contract details in CanvasRecorder.h.
    void SetTimelapseDabCapture(bool on);
    bool IsTimelapseDabCapture() const;
    bool TickTimelapseDabCapture();
    // Borrowed queue that runs the timelapse PNG encode off the main
    // thread (#492 item 2). Set by CanvasRegistry at construction; pass
    // nullptr to detach before the queue is destroyed (cancels any encode
    // in flight and returns the recorder to synchronous encoding).
    void SetTimelapseTaskQueue(TaskQueue* queue);
    // The window's timelapse segment folder (its CanvasRegistry's), for the
    // recorder this canvas makes. Set by CanvasRegistry at construction.
    void SetTimelapseSegmentFolder(std::shared_ptr<TimelapseSegments> folder);
    // Frames == recorded events; frame 0 is the Base state.
    size_t TimelapseFrameCount() const;
    // Capture timestamps (ms since the log started; #554 Phase A), index-
    // aligned with TimelapseFrameCount/RenderTimelapseFrame. Same flush
    // guard as TimelapseFrameCount (skipped mid-stroke). All zeros for a
    // log loaded from a pre-timestamp v1 blob ("no timing data").
    std::vector<uint32_t> TimelapseEventTimesMs() const;
    // The same two reads WITHOUT the flush (#766 P1-5): counting the
    // captures still on their way. For UI that reads on every render (the
    // Timelapse node); the bake and the save keep the flushing reads.
    size_t TimelapseQueuedFrameCount() const;
    std::vector<uint32_t> TimelapseQueuedEventTimesMs() const;
    // Replays into a recorder-owned scratch texture ("" on failure /
    // out of range). Monotonic access is O(1 patch) per step; backward
    // seeks rebuild from the Base. Callers must not release the id.
    std::string RenderTimelapseFrame(size_t index);
    // A replay walk is done: frees its scratch texture (#845).
    void EndTimelapseReplay();
    size_t TimelapseByteSize() const;
    // Where the recording lives (#766 P1-4): recorded bytes, what of them
    // is in RAM, GPU crops still queued, and the sealed segments.
    struct TimelapseStorage {
        size_t bytes = 0, residentBytes = 0, pendingCropBytes = 0;
        size_t segments = 0, writtenSegments = 0;
        size_t mirrorBytes = 0;   // the last frame masked patches compare with
    };
    TimelapseStorage TimelapseStorageInfo() const;
    // Block until every sealed segment is on disk (tests, the native save).
    void FinishTimelapseSegmentWrites();
    // CanvasRecorder::SealForBackup / SegmentWritesInFlight.
    size_t SealTimelapseForBackup();
    size_t TimelapseSegmentWritesInFlight();
    // Write the recording into a document store for Image node `nodeId`
    // (#766 P1-4, CanvasRecorder::SaveTo): new segments, then the manifest.
    // False when there is no recording or a write failed.
    bool SaveTimelapseTo(BlobStore& store, const std::string& nodeId);
    // Offer the recording a picture this canvas may show exactly as it is
    // (CanvasRecorder::OfferSourcePicture): a whole-canvas capture that IS
    // that picture is recorded as a reference to it. `hash` is the asset's
    // as the open document lists it; the picture is read from `docPath` on
    // a worker, never here. False without a recorder (recording never
    // armed), while resuming, or on a malformed argument.
    bool AddTimelapseSourcePicture(const std::string& docPath, const std::string& assetId,
                                   const std::string& hash);
    // A recording saved before store-once: offer it these pictures, and its
    // leading whole-canvas frames that decode to exactly one of them become
    // references to it (CanvasRecorder::ReferenceLeadingSources). Returns
    // how many did; 0 without a recorder.
    size_t ReferenceTimelapseSources(BlobStore& store, const std::vector<std::string>& assetIds);
    // The manifest only, for an autosave archive (CanvasRecorder::SaveManifestTo).
    bool SaveTimelapseManifestTo(BlobStore& store, const std::string& nodeId);
    void PurgeTimelapse();
    // Self-contained blob for the .mage (written by the JS save flow
    // via handle.writeAsset — production persistence, resolving #390 M7
    // as wire-don't-delete). Empty when nothing to persist. Non-const:
    // materializes a pending deferred layer-op patch first.
    std::vector<uint8_t> SerializeTimelapse();
    // A history scrub's walk (#766 P2-11): between Begin and End, each undo
    // or redo step widens one union instead of recording its own patch, and
    // End records one Bridge over it, so repeated scrubbing grows the log
    // by one event per release, not one per step. Nests by depth.
    void BeginTimelapseSeek();
    void EndTimelapseSeek();
    bool LoadTimelapse(const uint8_t* data, size_t length);
    // A recording parked in the document, resumed without reading it on the
    // first paint (CanvasRecorder::BeginResume, CanvasRegistry::
    // ResumeTimelapse). Begin returns the token, 0 when the log has content.
    // Finish records the Bridge a stale parked log is owed (as after Start).
    uint64_t BeginTimelapseResume();
    bool FinishTimelapseResume(uint64_t token, const uint8_t* data, size_t length);
    void TimelapseResumeCopyFailed(uint64_t token);
    void CancelTimelapseResume();
    // A CanvasRecorder::ResumeState, kept as int like RecordTimelapseMutation's kind.
    int TimelapseResumeState() const;
    // Internal hook, public so CanvasRegistry's cross-canvas ops can
    // found the Base before mutating a destination canvas. LayerOp
    // entries pass materializePending=false: a prop tick must not flush
    // the previous tick's coalesced pending patch.
    void EnsureTimelapseBase(bool materializePending = true);

    // Selection mask binding (lasso integration)
    //
    // The mask texture is made by the native lasso runtime (N5) or the
    // JS fallback rasterizer. The binding outlives the stroke that set
    // it, so the canvas holds its own ref, released on replace, clear
    // and destruction (#820). Empty string clears the binding (no mask
    // sampled during dab).
    void SetSelectionMask(const std::string& maskTextureId);
    void ClearSelectionMask();

    // Callbacks (JS observer pattern)
    using StrokeCommittedCallback = std::function<void(const StrokeResult&)>;
    using LayerChangedCallback    = std::function<void(const LayerId&, const LayerProps&)>;
    using LayerRemovedCallback    = std::function<void(const LayerId&)>;

    void SetStrokeCommittedCallback(StrokeCommittedCallback cb);
    void SetLayerChangedCallback(LayerChangedCallback cb);
    void SetLayerRemovedCallback(LayerRemovedCallback cb);

private:
    explicit Canvas(std::unique_ptr<CanvasImpl> impl);
    // Timelapse capture hook (#461): refreshes the composite and records
    // the affected bbox. `kind` is a CanvasRecorder::EventKind (kept as
    // int here so the recorder header stays out of this shape file).
    void RecordTimelapseMutation(int kind, int32_t x, int32_t y, int32_t w, int32_t h);
    // Capture the held mutations (#766) from the composite: only once no
    // layer's filter output is behind its pixels, unless `force` (a flush,
    // a stop, the hold's time limit).
    void LandHeldTimelapseCaptures(bool force) const;
    std::unique_ptr<CanvasImpl> _impl;
};

} // namespace magerie
