#pragma once

// LassoState — native lasso selection lifecycle.
//
// One instance per App, owned alongside CanvasRegistry. Holds the
// current selection state (ops + version) and the
// world-space clip polygons (typically Image-node canvas extents).
// Bumps a monotonic `version` counter on every mutation so consumers
// can invalidate caches.
//
// The selection ops + clip polygons feed the existing
// `LassoMask::Rasterize` math to produce per-canvas alpha masks;
// LassoState owns a small cache of these per-(canvasId, version,
// transform-hash) so repeated paint dabs on the same selection
// don't re-rasterize.
//
// Threading: main-thread only. All mutations + queries happen on
// the JS event loop.

#include "lasso/LassoMask.h"
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

class Canvas;
class TextureRegistry;

class LassoState {
public:
    explicit LassoState(TextureRegistry& textureRegistry);
    ~LassoState();

    LassoState(const LassoState&) = delete;
    LassoState& operator=(const LassoState&) = delete;

    // Selection state. An inverted selection is ordinary ops (Cmd+Shift+I
    // bakes the complement in JS, buildInvertedOps), so there is no flag.

    /// Monotonic version counter. Bumps on every state change. Use
    /// as a cache key for derived data (rasterized masks, etc).
    uint64_t Version() const;

    /// Number of ops currently in the selection.
    size_t OpCount() const;

    /// True iff there are no ops.
    bool IsEmpty() const;

    /// Append an op to the selection. Bumps version.
    void ApplyOp(LassoOpType type,
                 const std::vector<float>& polygonX,
                 const std::vector<float>& polygonY);

    /// Drop all ops. Bumps version.
    void Clear();

    /// Replace clip polygons (typically the world-space Image-node
    /// canvas extents). Bumps version (caches re-key).
    void SetClipPolygons(const std::vector<LassoClipPolygon>& clipPolygons);

    /// Translate every op polygon by (dx, dy). Bumps version.
    void Translate(float dx, float dy);

    /// Snapshot the current ops list (copy). Useful for serialization
    /// and for the per-canvas mask cache lookup key.
    std::vector<LassoOp> SnapshotOps() const;

    // Per-canvas mask cache
    //
    // `MaskForCanvas` rasterizes the current ops into the given
    // canvas's pixel space and uploads the result as a canvas-size
    // texture (alpha expanded to RGBA). The result is cached by
    // (canvasId, version, transform-hash). Repeated calls with the
    // same key return the same texture id without re-rasterizing.
    // The cache keeps ONE mask per canvas (#820): a miss drops the
    // canvas's previous mask, so selection edits and node moves do
    // not pile up a texture each for the canvas's whole life.
    //
    // The mask is registered in `TextureRegistry`; LassoState owns
    // one refcount per cache entry. Caller treats the returned id
    // as borrowed (don't release). A canvas given the id through
    // `Canvas::SetSelectionMask` takes its own ref, so a dropped
    // entry never leaves a canvas sampling a freed texture.
    //
    // The transform hash encodes the canvas's mapping from world
    // space to its pixel space — node position, rotation, canvas
    // dimensions. When any of these change, the cache entry is
    // replaced and re-rasterized.

    std::string MaskForCanvas(const Canvas& canvas,
                              float worldOriginX, float worldOriginY,
                              float pxPerUnit,
                              const std::string& transformHash);

    /// Drop a single canvas's mask cache entry (e.g. on node
    /// deletion). Releases the GPU texture refcount.
    void InvalidateCanvasCache(const std::string& canvasId);

    /// Drop every cache entry. Releases all texture refcounts.
    void ClearCache();

    /// Number of cached masks (for tests / debug).
    size_t CacheSize() const;

private:
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
