#pragma once

// Canvas's private state (the pimpl) and the small types it holds, shared
// by Canvas.cpp and the feature files beside it (CanvasOutput.cpp,
// CanvasStrokeLayer.cpp). Not a
// public header: everything outside canvas/ goes through Canvas.h.

#include "canvas/Canvas.h"
#include "canvas/CanvasRecorder.h"
#include "canvas/HistoryStore.h"
#include "canvas/PixelStepper.h"
#include "canvas/StrokeModes.h"
#include "renderer/TextureRegistry.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

// BlendMode → renderer COMPOSITE int (the `BlendTextures` / `BlitTexture`
// blendMode arg). Mirrors `BLEND_MODE_MAP` in `js/src/nodes/blend/
// blendUtils.ts` and `COMPOSITE_BLEND_MODE` in `js/src/brush/
// BrushEngine.ts`. The renderer reserves int 6 for the brush eraser
// composite, so numbers after `subtract` shift by one.
//
// Dab-time uses a different int: the `brushStamp` kernel's local
// {0=normal, 1=erase, 2=stroke-layer} taxonomy. The strokeLayer
// composite pattern always uses mode 2 at dab time so renderingMode
// drives accumulation; the brush's actual BlendMode is applied at the
// strokeLayer→layer composite step (this function).
inline int BlendModeToCompositeInt(BlendMode m) {
    switch (m) {
        case BlendMode::Normal:      return 0;
        case BlendMode::Multiply:    return 1;
        case BlendMode::Screen:      return 2;
        case BlendMode::Overlay:     return 3;
        case BlendMode::Add:         return 4;
        case BlendMode::Subtract:    return 5;
        case BlendMode::Erase:       return 6;
        case BlendMode::SoftLight:   return 7;
        case BlendMode::HardLight:   return 8;
        case BlendMode::ColorDodge:  return 9;
        case BlendMode::ColorBurn:   return 10;
        case BlendMode::Darken:      return 11;
        case BlendMode::Lighten:     return 12;
        case BlendMode::Difference:  return 13;
        case BlendMode::Exclusion:   return 14;
        case BlendMode::Hue:         return 15;
        case BlendMode::Saturation:  return 16;
        case BlendMode::Color:       return 17;
        case BlendMode::Luminosity:  return 18;
        case BlendMode::VividLight:  return 19;
        case BlendMode::LinearLight: return 20;
        case BlendMode::PinLight:    return 21;
        case BlendMode::LinearBurn:  return 22;
        // Smudge and Clone write in place on the strokeLayer (a canvas
        // copy at BeginStroke); the composite step is an identity blit,
        // so this composite int is unused (placeholder 0).
        case BlendMode::Smudge:      return 0;
        case BlendMode::Clone:       return 0;
        case BlendMode::Heal:        return 0;
    }
    return 0;
}

// Dab-time blend mode for the brushStamp / brushStampTextured kernel.
// {0=Normal Porter-Duff, 1=Erase, 2=stroke-layer with renderingMode}.
// The strokeLayer pattern uses mode 2 for every brush mode except
// Smudge (which handles itself via BrushSmudge) — see `Dab()` below.
inline constexpr int kDabBlendModeStrokeLayer = 2;

// Bounding box of dab footprints within a stroke. Recorded as floats
// during Dab(); converted to integer pixel rect for `StrokeResult`.
struct StrokeBounds {
    float minX = 0, minY = 0, maxX = 0, maxY = 0;
    bool  any  = false;
    // The history tiles the stroke touched (#766): one flag per
    // Canvas::kHistoryTileSize cell of the canvas, marked per dab with the
    // footprint grown by `tilePad` (AA fringe, edge reach). Empty = not
    // tracked (the entry falls back to the bbox).
    std::vector<uint8_t> tiles;
    int tileCols = 0, tileRows = 0, tilePad = 0;
    void trackTiles(int canvasW, int canvasH, int pad) {
        const int t = Canvas::kHistoryTileSize;
        tileCols = (canvasW + t - 1) / t;
        tileRows = (canvasH + t - 1) / t;
        tilePad  = pad;
        tiles.assign(static_cast<size_t>(tileCols) * static_cast<size_t>(tileRows), 0);
    }
    // A fresh bounds that keeps this one's tile grid (stroke-layer wipes).
    StrokeBounds clearedKeepingGrid() const {
        StrokeBounds b;
        if (!tiles.empty()) {
            b.tileCols = tileCols; b.tileRows = tileRows; b.tilePad = tilePad;
            b.tiles.assign(tiles.size(), 0);
        }
        return b;
    }
    void include(float x, float y, float r) {
        if (!any) {
            minX = x - r; minY = y - r;
            maxX = x + r; maxY = y + r;
            any  = true;
        } else {
            if (x - r < minX) minX = x - r;
            if (y - r < minY) minY = y - r;
            if (x + r > maxX) maxX = x + r;
            if (y + r > maxY) maxY = y + r;
        }
        if (tiles.empty()) return;
        const float t = static_cast<float>(Canvas::kHistoryTileSize);
        const float g = r + static_cast<float>(tilePad);
        const int tx0 = std::max(0, static_cast<int>(std::floor((x - g) / t)));
        const int ty0 = std::max(0, static_cast<int>(std::floor((y - g) / t)));
        const int tx1 = std::min(tileCols - 1, static_cast<int>(std::floor((x + g) / t)));
        const int ty1 = std::min(tileRows - 1, static_cast<int>(std::floor((y + g) / t)));
        for (int ty = ty0; ty <= ty1; ty++) {
            for (int tx = tx0; tx <= tx1; tx++) tiles[static_cast<size_t>(ty) * tileCols + tx] = 1;
        }
    }
};

// Wet stroke buffers
//
// Every buffer a wet stroke (IsWetStroke, docs/archive/design/wet-mix-design.md) owns on top
// of the ordinary stroke's. One struct, allocated whole by
// AllocWetStrokeBuffers and released whole by ReleaseWetStrokeBuffers, so the
// commit / cancel / layer-removed / destructor paths cannot drift apart. They
// had: four hand-kept release lists, of which a cancelled wet stroke skipped
// the three snapshots (two of them full-canvas RGBA16F) and a canvas released
// mid-stroke skipped all of it. Pinned in js/tests/wet-mix.test.tsx.

struct WetStrokeBuffers {
    // RGBA16F copy of the layer that the drag and soften modify in place (the
    // dragged canvas). The stroke's own paint goes to the ordinary transparent
    // strokeLayer, and the commit composites strokeLayer over THIS instead of
    // preStrokeSnapshot, so blend mode, opacity, edges, wash blur and alpha
    // lock all still apply.
    std::string base;
    // RGBA16F dab-sized square that travels with the dab (what the brush
    // carries). Cleared to transparent at stroke start.
    std::string pickup;
    // Its opaque-reference load (#682): same dims, .r only, cleared to 0 with
    // it. What a fully opaque canvas would have left in each texel under the
    // rates the stroke actually ran, so pickup / pickupRef is exactly what the
    // bristles sampled (see IRenderer::BrushStampWet).
    std::string pickupRef;
    // Per-stroke read-only copies of base / strokeLayer / pickup that
    // BrushStampWet's neighbourhood taps (blur box, pickup average) read, so a
    // dab never reads a texel another thread in the same dispatch is writing
    // (an intra-dispatch race that diverges Mac vs D3D11; see
    // IRenderer::BrushStampWet). Same dims as the buffers they mirror.
    std::string baseSnap;
    std::string depSnap;
    std::string pickupSnap;
};

// CanvasImpl
//
// PIMPL'd internals. N1 fills the layer model + texture allocation; N2/N4/N6
// fill stroke / history / persistence wiring. The header documents the
// public surface; this file owns the data.

struct CanvasImpl {
    CanvasId    id;
    uint32_t    width  = 0;
    uint32_t    height = 0;
    // Borrowed; the renderer and registry outlive every Canvas (owned by App).
    IRenderer*       renderer        = nullptr;
    TextureRegistry* textureRegistry = nullptr;

    struct LayerEntry {
        LayerId     id;
        std::string textureId;   // GPU texture id (registry-owned, ref-counted)
        LayerProps  props;
        // Optional live display-override texture (#388, live filter Option B):
        // the per-frame `runFilterGraph` output during a stroke (or a layer
        // drag's raw view). When set, the COMPOSITE paths blend this id in place
        // of the layer's texture. BORROWED: JS owns the lifetime; the canvas
        // never retains/releases it. At rest a filtered layer shows
        // `filterTextureId` (below) instead.
        std::optional<std::string> displayTextureId;
        // The pipeline's filter output for this layer (#766,
        // SetLayerFilterTexture): RETAINED, released when replaced, cleared,
        // or the layer or canvas goes. `filterRev` is the contentRev it was
        // set at; a layer whose contentRev moved past it shows pixels the
        // filter has not caught up with yet.
        std::string filterTextureId;
        uint64_t filterRev = 0;
        // The id the composite should sample for this layer: the live
        // override, else the filter output, else the raw layer texture.
        const std::string& DisplayTexture() const {
            if (displayTextureId.has_value()) return *displayTextureId;
            return filterTextureId.empty() ? textureId : filterTextureId;
        }
        // Monotonic PIXEL-content revision (#493). A stroke paints IN PLACE -
        // `textureId` is only reassigned on layer creation, ResizeCanvas and
        // resize-undo - so texture identity is NOT a change signal. The save /
        // autosave bakes gate their per-layer PNG re-encode on this instead;
        // keying on the id alone silently persisted pre-repaint pixels.
        // Bumped by BumpLayerContentRev at the three write funnels: see the
        // comment there for why that set is complete.
        uint64_t contentRev = 0;
    };
    std::vector<LayerEntry> layers;  // 0 = bottom, back() = top
    LayerId    activeLayer;
    uint64_t   nextLayerSeq = 1;

    // Refcount owned by THIS canvas (#820): the mask stays bound after the
    // stroke that set it, and every Dab / RenderDabs reads it, so the
    // canvas holds it alive. Its makers (LassoState's cache, the JS
    // fallback rasterizer) drop theirs whenever they like.
    std::string selectionMaskTextureId;

    // Per-canvas paint history (N4). Each entry holds a refcounted
    // snapshot of one layer's pixels at the time the entry was
    // pushed. CommitStroke pushes the pre-stroke layer state to
    // undoStack and clears redoStack. Undo pops top of undoStack,
    // captures the current layer state, pushes that onto redoStack,
    // and restores the layer from the popped snapshot. Redo is
    // symmetric. The history is paint-scoped (per the README): layer
    // add/remove/move/setProps don't push entries here; the unified
    // ActionLog handles those JS-side.
    struct HistoryEntry {
        LayerId     layerId;
        std::string textureSnapshot;  // refcount owned by THIS entry
        int32_t     boundsX = 0, boundsY = 0, boundsW = 0, boundsH = 0;
        size_t      byteSize = 0;     // the snapshot's own bytes (w*h*4)
        // Identity (#766). Assigned once at push from nextHistorySerial and
        // carried through every undo / redo / seek move, so it names the
        // same edit for the entry's whole life. Serials grow bottom-to-top
        // on the undo stack and top-to-bottom on the redo stack. The undo
        // log keeps the serial of the entries each paint action owns and
        // trims exactly those when it evicts the action
        // (DiscardHistoryThrough), instead of guessing by count.
        uint64_t    serial = 0;
        // Tiled snapshot (#766): when non-empty, textureSnapshot is an ATLAS
        // of just these rects (row-major, atlasCols per row) and bounds* is
        // their union. Empty = one rect at bounds* (cropped) or the layer.
        std::vector<Canvas::HistoryTileRect> tiles;
        int32_t     atlasCols = 0;
        // Off the GPU (#766): set when the HistoryStore moved the pixels to
        // encoded memory / the spill file; textureSnapshot is then empty and
        // EnsureResident brings them back on use.
        std::shared_ptr<StoredHistoryPixels> stored;
        // Process-wide LRU order across canvases: the tiers move and drop
        // the smallest first. Set at push and whenever the entry is used.
        uint64_t    useStamp = 0;
        // The renderer could not queue a copy of it (#920): the drain reads
        // it back instead.
        bool        noAsyncCopy = false;

        // Resize (dimension-change) entry support (#333). A normal paint
        // entry restores ONE layer's pixels in place at fixed canvas
        // dims; a resize entry restores the WHOLE canvas — its
        // dimensions plus every layer's texture — because resize/crop/
        // rotate change the canvas size and reallocate all layers. When
        // `isResize` is true, `layerId` / `textureSnapshot` are unused;
        // `resizeW`/`resizeH` are the dimensions to restore and
        // `layerSnaps` holds one owned texture per layer (sized
        // resizeW×resizeH). Undo/Redo SWAP these textures into the layer
        // entries (the size changes, so an in-place blit can't work).
        bool        isResize = false;
        uint32_t    resizeW = 0, resizeH = 0;
        std::vector<std::pair<LayerId, std::string>> layerSnaps;
    };
    std::vector<HistoryEntry> undoStack;
    std::vector<HistoryEntry> redoStack;
    uint64_t nextHistorySerial = 1;
    // No count cap and no per-canvas byte cap (#766): the registry's
    // HistoryStore bounds every canvas's history under one budget, moving
    // old entries off the GPU and dropping the oldest past the disk budget.
    HistoryStore* historyStore = nullptr;   // the registry's; null = unbounded
    // Copies of entries on their way off the GPU (#920), oldest first.
    // Keyed by texture id: ids are never reused and a snapshot's pixels never
    // change, so whichever entry holds the id when the copy lands gets them
    // (a seek moves snapshots between entries), and an undo / redo / drop
    // meanwhile leaves a copy that lands for nobody.
    struct HistoryCopy {
        uint64_t ticket = 0;
        std::string texId;
        int w = 0, h = 0;
    };
    std::vector<HistoryCopy> historyCopies;
    // Undo entries the history budget dropped, or that went with an entry
    // whose pixels could not be read back (not the undo log's own
    // eviction). The History popover reads it to say WHY the oldest steps
    // are gone (#766).
    size_t   historyDroppedForMemory = 0;

    bool         strokeInProgress = false;
    LayerId      currentStrokeLayer;
    StrokeOpts   currentStrokeOpts;
    // Pre-stroke layer snapshot. Returned in StrokeResult so callers
    // can record an undo entry against it; N4 (history native) will
    // keep this alive across multiple strokes inside CanvasImpl. With
    // the strokeLayer composite pattern the layer texture is NOT
    // touched until CommitStroke, so cancel doesn't need a restore;
    // we still snapshot here for the StrokeResult contract and the
    // future history stack.
    std::string  preStrokeSnapshot;
    // Captured at BeginStroke when opts.alphaLock=true; used at
    // CommitStroke to re-apply the original alpha mask after the
    // strokeLayer composite.
    std::string  alphaLockSnapshot;
    // Allocated at BeginStroke as a transparent texture (or a canvas
    // copy for Smudge); receives all dabs; composited onto the layer
    // at CommitStroke with `opts.blendMode` + `opts.opacity`. Released
    // at Commit/Cancel.
    std::string  strokeLayer;
    // Smudge state — the BrushSmudge primitive needs the previous
    // dab's position so it can sample pixels around it and blend
    // them into the current dab's footprint. First dab in a stroke
    // sets (prevX, prevY) = (x, y) so the kernel degenerates to a
    // no-op; subsequent dabs read the carried previous position.
    float        smudgePrevX    = 0.0f;
    float        smudgePrevY    = 0.0f;
    bool         smudgeHasPrev  = false;
    // The Pixel brush's grid walk for the stroke in flight (StrokeOpts::
    // aliasedShape): it holds one pixel back, stamped at CommitStroke.
    PixelStepper pixelStepper;
    bool         pixelStepping = false;  // inside Dab(), stamping a stepped dab
    // Per-stroke grain offset (Moving grain): randomised at BeginStroke so each
    // stroke samples a different part of the grain texture (overlapping strokes
    // fill holes instead of stacking). Passed to BrushStamp; used by sampleGrainLod.
    float    grainOffsetX = 0.0f;
    float    grainOffsetY = 0.0f;
    uint32_t grainRngState = 0x9e3779b9u;  // advanced per stroke
    uint32_t grainSeedState = 0;           // a seeded stroke's draws
    // Live Wet Edges preview: a canvas-sized copy of the stroke buffer with
    // the dried-wash outline applied over the dab region (+ the outline's
    // reach) each frame, so the outline shows WHILE painting. Burnt Edges and
    // Wash Blur stay lift-only (non-local, they caused artifacts live), so a
    // wet/burnt stroke still darkens slightly at commit. Allocated at
    // BeginStroke when opts.wetEdges > 0 on a composite (non-in-place) stroke.
    std::string  edgesPreview;

    // Wet path buffers (see WetStrokeBuffers). Allocated at BeginStroke for
    // wet strokes only (IsWetStroke), dropped at Commit/Cancel. Empty otherwise.
    WetStrokeBuffers wetBufs;
    // Wet-blur base — pre-blurred snapshot, used as the composite
    // base under the stroke when opts.wetBlur > 0. Pre-computed once
    // at BeginStroke so per-dab live preview doesn't pay for the
    // blur. Empty when wetBlur == 0 (the regular snapshot is used).
    std::string  wetBlurBase;
    // Transparent base — fully-transparent texture allocated for
    // Smudge mode's live preview. BlendTexturesRegion with a
    // transparent base + strokeLayer (Normal) gives clean replace
    // semantics: layer pixel = strokeLayer pixel exactly (including
    // partial alpha). The "strokeLayer as both inputs" trick would
    // over-brighten partial-alpha pixels (Porter-Duff over of a
    // texture with itself is NOT identity below alpha=1).
    std::string  transparentBase;
    StrokeBounds currentStrokeBounds;
    // Dab batch mode (#248). When dabBatchActive, Dab() accumulates the
    // common-path (non-smudge, non-pull) dabs into pendingDabs + a bbox
    // instead of stamping+compositing each one; EndDabBatch() flushes them
    // in ONE BrushStampBatch + ONE composite. Collapses the catch-up tick's
    // per-dab GPU fan-out (a command-buffer commit + composite per dab) into
    // one of each. Driven by the live catch-up restamp tick (#248/#276).
    bool                 dabBatchActive = false;
    std::vector<DabOpts> pendingDabs;
    StrokeBounds         dabBatchBounds;

    // Dab capture (#554 Phase C): dirty union of COMPOSITED dab footprints
    // since the last captured dab tick (batched dabs join at EndDabBatch's
    // flush; ClearStrokeLayer's wipe region joins too). Consumed/reset by
    // TickTimelapseDabCapture; folded into the commit patch if uncaptured.
    StrokeBounds timelapseDabDirty;
    // A DabDelta landed for the current stroke — the CancelStroke revert
    // patch trigger (mid-stroke deltas need un-drawing on cancel).
    bool timelapseDabCapturedThisStroke = false;
    // A history seek in progress (#766 P2-11): Undo/Redo/Bridge events
    // join this union instead of each capturing a patch, and the seek's
    // end records one Bridge over it. Depth, so seeks may nest.
    int timelapseSeekDepth = 0;
    bool timelapseSeekAny = false;
    int32_t timelapseSeekX0 = 0, timelapseSeekY0 = 0, timelapseSeekX1 = 0, timelapseSeekY1 = 0;

    Canvas::StrokeCommittedCallback strokeCommittedCallback;
    Canvas::LayerChangedCallback    layerChangedCallback;
    Canvas::LayerRemovedCallback    layerRemovedCallback;

    // Cached composite of all visible layers. Allocated lazily on the
    // first multi-layer `CompositeTextureId()` call and reused across
    // calls; recomposed in place when `compositeDirty` is set.
    // Released in the destructor.
    // `mutable` because `CompositeTextureId()` is `const` per the public
    // contract.
    mutable std::string compositeTextureId;
    // Dirty-tracking for the cached composite. true means the cached
    // pixels in `compositeTextureId` are stale against the live layer
    // stack and must be rebuilt before being returned; false means the
    // cache is current and `CompositeTextureId()` can short-circuit.
    // Initial state is `true` so the first call always builds.
    // Mutation points (layer add/remove/move, prop change, history
    // pop/push that restores pixels, cross-canvas blits, stroke
    // commit/cancel) set this. `Dab()`'s region-clipped refresh keeps
    // it cleared — the in-stroke composite cache stays current within
    // the dab footprint and outside-footprint pixels haven't moved.
    mutable bool compositeDirty = true;

    // Moves on every change to what the composite shows: each dab, each
    // commit, undo, a layer op or a prop change (Canvas::LiveRevision).
    uint64_t liveRev = 0;
    // The output composite (Canvas::OutputTextureId): the visible layers
    // without guides, built only when asked and only while a guide shows;
    // `outputRev` is the liveRev it was built at.
    mutable std::string outputTextureId;
    mutable uint64_t outputRev = ~uint64_t{0};
    mutable int outputW = 0, outputH = 0;

    // Tests: what the last CommitStroke rewrote (Canvas::CommitStatsForTests),
    // and a switch back to the pre-bounds full-canvas commit, the reference
    // the bounded commit is held byte-exact against.
    Canvas::CommitStats lastCommitStats;
    bool fullCommitForTests = false;

    // History-frame scratch composite (#458 Phase 0). Owned; reused
    // across RenderHistoryFrame calls (recomposited in place when the
    // frame dims match, so the returned id stays stable for display
    // binding). Released in the destructor.
    std::string historyFrameTextureId;
    uint32_t    historyFrameW = 0, historyFrameH = 0;

    // A history reconstruction (#458 Phase 0, shared with the walk below):
    // per-layer scratch copies keyed by layer id, at w x h. resizeCrossed:
    // a resize entry was crossed, so `layers` IS the layer universe (the
    // live textures are at the wrong dims) and a miss means the layer did
    // not exist there. Owned textures; ReleaseScratchLayers frees them.
    struct HistoryScratch {
        std::unordered_map<std::string, std::string> layers;
        bool     resizeCrossed = false;
        uint32_t w = 0, h = 0;
    };

    // What a history walk was built against (#766 P2-3): the stacks' shape
    // and every live layer's texture + pixel revision. Any difference means
    // the history (or a live layer the walk composites) moved under it.
    struct HistoryShape {
        size_t   cursor = 0, total = 0;
        uint64_t undoBottom = 0, undoTop = 0, redoBottom = 0, redoTop = 0;
        uint32_t width = 0, height = 0;
        std::vector<std::pair<std::string, uint64_t>> layers;
        bool operator==(const HistoryShape& o) const {
            return cursor == o.cursor && total == o.total &&
                   undoBottom == o.undoBottom && undoTop == o.undoTop &&
                   redoBottom == o.redoBottom && redoTop == o.redoTop &&
                   width == o.width && height == o.height && layers == o.layers;
        }
    };
    HistoryShape CurrentHistoryShape() const {
        HistoryShape s;
        s.cursor = undoStack.size();
        s.total  = undoStack.size() + redoStack.size();
        if (!undoStack.empty()) { s.undoBottom = undoStack.front().serial; s.undoTop = undoStack.back().serial; }
        if (!redoStack.empty()) { s.redoBottom = redoStack.front().serial; s.redoTop = redoStack.back().serial; }
        s.width  = width;
        s.height = height;
        s.layers.reserve(layers.size());
        for (const auto& l : layers) s.layers.emplace_back(l.textureId, l.contentRev);
        return s;
    }

    // One-pass history walk (#766 P2-3; contract at Canvas::BeginHistoryWalk).
    // Begin replays the undo stack ONCE from the cursor down to state 0 into
    // `scratch`, capturing before each restore the pixels it overwrites as
    // patches[i] (the step from state i to i + 1). Frames then climb: a
    // patch per state below the cursor, a redo entry per state above it.
    struct HistoryWalkPatch {
        // A paint step: the after-edit pixels in the source entry's shape
        // (layerId, bounds, tiles), on the GPU (textureSnapshot) or, when
        // the source entry was off the GPU, encoded in memory (stored).
        // Neither set = the step restores nothing.
        HistoryEntry   entry;
        // A resize step: the whole reconstruction before the swap.
        bool           isResize = false;
        HistoryScratch before;
    };
    // GPU bytes the walk's paint patches may hold. The rest are read back
    // and encoded like a demoted entry: without a cap the patches mirror the
    // GPU tier (HistoryStore's 256 MB), and since the newest entries' patches
    // are the last a climb spends, that copy would stay for the whole bake.
    // An encode costs ~1 ms per MB, once per bake.
    static constexpr size_t kHistoryWalkGpuPatchBytes = 64ull * 1024 * 1024;
    struct HistoryWalk {
        bool           active = false;
        HistoryShape   shape;
        HistoryScratch scratch;
        size_t         state = 0;            // the state `scratch` holds
        std::vector<HistoryWalkPatch> patches;
        size_t         gpuPatchBytes = 0;    // paint patches on the GPU
        // The walk's own composite (not historyFrameTextureId, so a preview
        // render during a bake cannot overwrite a frame in use).
        std::string    frameTextureId;
        uint32_t       frameW = 0, frameH = 0;
    };
    HistoryWalk historyWalk;

    // Timelapse recording log (#458 Phase 2 / #461). Lazily constructed
    // by StartTimelapseRecording — only Image-node paint sessions carry
    // one; scratch/preview canvases never pay for capture.
    std::unique_ptr<CanvasRecorder> recorder;
    // A held capture (#766) landed by force (a flush, the hold's time
    // limit, the next mutation's entry) while a layer filter was still
    // behind: it recorded the canvas before the filter's output for its
    // pixels arrived. The kind of the first one, recorded again, full
    // canvas, when that output arrives (SetLayerFilterTexture); -1 = none.
    int timelapseCatchUpKind = -1;
    // Borrowed; carries the recorder's PNG encode off the main thread
    // (#492 item 2). Null in contexts without an App (unit tests), which
    // keeps the encode synchronous.
    TaskQueue* timelapseTaskQueue = nullptr;
    // The window's segment folder (CanvasRegistry); null = the default.
    std::shared_ptr<TimelapseSegments> timelapseSegmentFolder;

    std::vector<LayerEntry>::iterator FindLayer(const LayerId& layerId) {
        return std::find_if(layers.begin(), layers.end(),
            [&](const LayerEntry& e) { return e.id == layerId; });
    }
    std::vector<LayerEntry>::const_iterator FindLayer(const LayerId& layerId) const {
        return std::find_if(layers.begin(), layers.end(),
            [&](const LayerEntry& e) { return e.id == layerId; });
    }

    // Release every GPU texture a history entry owns. A paint entry
    // owns one `textureSnapshot`; a resize entry owns one snapshot per
    // layer in `layerSnaps`. Used by every history-cleanup site
    // (destructor, ClearHistory, redo-stack clear, byte/count eviction)
    // so resize entries can't leak their per-layer snapshots.
    void ReleaseHistoryEntry(HistoryEntry& e) {
        e.stored.reset();   // frees its spill range (RAII)
        if (!textureRegistry) return;
        if (!e.textureSnapshot.empty()) {
            textureRegistry->ReleaseTexture(e.textureSnapshot);
            e.textureSnapshot.clear();
        }
        for (auto& snap : e.layerSnaps) {
            if (!snap.second.empty()) textureRegistry->ReleaseTexture(snap.second);
        }
        e.layerSnaps.clear();
    }

    void ReleaseScratchLayers(HistoryScratch& s) {
        if (textureRegistry) {
            for (auto& kv : s.layers) {
                if (!kv.second.empty()) textureRegistry->ReleaseTexture(kv.second);
            }
        }
        s.layers.clear();
    }

    // Free everything a history walk holds and end it (#766 P2-3). Called
    // by EndHistoryWalk, the destructor, and every history mutation.
    void ReleaseHistoryWalk() {
        HistoryWalk& w = historyWalk;
        if (!w.active && w.patches.empty() && w.scratch.layers.empty() && w.frameTextureId.empty()) return;
        ReleaseScratchLayers(w.scratch);
        for (auto& p : w.patches) {
            ReleaseHistoryEntry(p.entry);
            ReleaseScratchLayers(p.before);
        }
        if (!w.frameTextureId.empty() && textureRegistry) textureRegistry->ReleaseTexture(w.frameTextureId);
        w = HistoryWalk{};
    }
};

// Build the clip-mask + display-override-aware LayerInput list for the visible
// layer stack, bottom-up. Mirrors the JS `composeLayerRange` resolution
// (compositing.ts): each clipping-mask layer's `clipBaseIdx` points at the
// FILTERED-list index of the layer directly below it in the full stack, and a
// clip layer whose base is hidden / has no texture / isn't emitting is dropped
// (matching the JS per-pass semantics). `DisplayTexture()` feeds a #388 display-
// override in place of the raw layer texture when one is set.
// `texOf(layer)` resolves the texture the composite samples for a layer;
// an empty result drops the layer (matching "no texture / not emitting").
// The default resolver is `DisplayTexture()`; RenderHistoryFrame passes a
// scratch-substituting resolver (#458 Phase 0) so the clip-mask semantics
// stay defined in exactly one place.
template <typename TexOf>
std::vector<TextureRegistry::LayerInput> BuildCompositeInputsWith(
        const CanvasImpl& impl, TexOf&& texOf) {
    std::vector<TextureRegistry::LayerInput> inputs;
    inputs.reserve(impl.layers.size());
    std::unordered_map<std::string, int> filteredIdxByLayerId;
    for (size_t i = 0; i < impl.layers.size(); i++) {
        const auto& layer = impl.layers[i];
        if (!layer.props.visible) continue;
        const std::string& tex = texOf(layer);
        if (tex.empty()) continue;
        int clipBaseIdx = -1;
        if (layer.props.clippingMask) {
            if (i == 0) continue;                            // no layer below to clip to
            const auto& base = impl.layers[i - 1];
            if (!base.props.visible || texOf(base).empty()) continue;
            auto it = filteredIdxByLayerId.find(base.id);
            if (it == filteredIdxByLayerId.end()) continue;  // base not emitting
            clipBaseIdx = it->second;
        }
        filteredIdxByLayerId[layer.id] = static_cast<int>(inputs.size());
        TextureRegistry::LayerInput in;
        in.textureId    = tex;
        in.opacity      = layer.props.opacity;
        in.blendMode    = BlendModeToCompositeInt(layer.props.blendMode);
        in.clippingMask = layer.props.clippingMask;
        in.clipBaseIdx  = clipBaseIdx;
        inputs.push_back(std::move(in));
    }
    return inputs;
}

// The live refreshes a stroke's dabs drive (Canvas.cpp), for the feature
// files that change the stroke buffer another way (CanvasStrokeLayer.cpp).
void RefreshMultiLayerCompositeRect(CanvasImpl& impl, float minX, float minY, float maxX, float maxY);
void IncludeTimelapseDabDirty(CanvasImpl& impl, float x, float y, float r);
void LivePreviewCompositeRect(CanvasImpl& impl, const std::string& layerTextureId,
                              float minX, float minY, float maxX, float maxY);

} // namespace magerie
