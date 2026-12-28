#pragma once

// The dab router (#770 P1.4): what happens to a world-space dab after the
// coordinator emits it. A port of usePainting.ts `handleWorldDab` and the
// fast paths of `stampDabOnImageNode` / `stampDabOnBrushNode` (with
// dabRouting.ts), byte for byte: the solo-node fast path and its promotion,
// the walk over the nodes a dab can land on, the brush node's preview pad,
// the node-local hit test, the texture transform, the wet-term rescale and the
// canvas dab call.
//
// What stays in JS: everything that is resolved once per node per stroke. On a
// node's first overlapped dab the router asks its hooks for the node's stamp
// plan (JS `buildImageStampPlan` + the clone / heal offset lock), and a dab
// whose node has no live canvas session yet goes through the hooks' full stamp
// path (session ensure, stroke begin, the begin side effects, then the dab).
// Once a node's session is active the router stamps it itself, straight into
// the native canvas, until the session leaves the active set.
//
// The JS side keeps the router's inputs current (`SetContext` at stroke begin
// and whenever the node list, the paintable set, the recording target or the
// brush settings change; `EngineAdded` / `EngineRemoved` / `EnginesCleared`
// mirror the board's in-flight stroke keys (JS `ActiveStrokes`); `ResetStroke` wherever JS clears the
// per-stroke plans).

#include "stroke/StrokeTypes.h"

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace magerie {
class CanvasRegistry;
}

namespace magerie::stroke {

// One node a dab can land on, as JS resolves it at push time.
struct RouterNode {
    enum class Kind { Image, Brush };
    std::string id;
    Kind kind = Kind::Image;  // Image: a paintable image or flipbook node
    double x = 0;
    double y = 0;
    double w = 0;             // node.width ?? NODE_WIDTH
    double h = 0;             // node.height ?? NODE_HEIGHT
    double rotation = 0;      // node.rotation ?? 0 (image nodes)
    double previewPad = 0;    // brush: the preview's side padding (0 when minimal)
    double headerOffset = 0;  // brush: header + top padding (0 when minimal)
};

// The router's per-stroke inputs (usePainting's refs at the time of the dab).
struct RouterContext {
    // The walk list (dabRouting.ts buildStrokeWalkList): the paintable image
    // nodes plus the recording brush node, in reverse z order.
    std::vector<RouterNode> walk;
    // brushSettingsRef.current !== null: a dab with no settings is dropped.
    bool hasSettings = false;
    // recordingBrushNodeRef.current !== null: the brush node's preview pad is
    // the target, and the solo fast path is off.
    bool recording = false;
    // BRUSH_PREVIEW_HEIGHT, the brush preview's height in node units.
    double brushPreviewHeight = 0;
    // The Pixel brush (settings.pixelShape): a dab's size is a diameter in
    // canvas pixels, so the canvas radius is size / 2, not through the node's
    // fit.
    bool pixelSized = false;
};

// computeContainTransform's scale and letterbox offsets.
struct ContainTransform {
    double scale = 1;
    double offsetX = 0;
    double offsetY = 0;
};

// computeContainTransform (graph-model/containTransform.ts), in JS order.
ContainTransform ComputeContainTransform(double containerWidth, double containerHeight,
                                         double canvasWidth, double canvasHeight);

// A node's live canvas session, as the full stamp path left it: the canvas
// the router may stamp itself, and the `ActiveStrokes` key whose presence
// says the session is still active.
struct RouterSession {
    std::string canvasId;
    std::string trackingKey;
};

// The JS side of the router. Each call runs synchronously, in walk order,
// between the router's own canvas calls, so the canvas stream keeps JS's order.
class DabRouterHooks {
public:
    virtual ~DabRouterHooks() = default;

    // An image node's first overlapped dab this stroke: build its stamp plan.
    // False when the node is skipped for the rest of the stroke (a null plan:
    // locked layer, masked out, no settings).
    virtual bool BuildPlan(std::size_t walkIndex, const WorldDab& dab, ContainTransform& plan) = 0;

    // The full image stamp path (stampDabOnImageNode with the node's plan),
    // by node id: the solo path stamps a node it holds from an older walk.
    // Returns true and fills `session` when the node's session is active
    // afterwards (plan.fast set and its key in the active set).
    virtual bool StampImage(const std::string& nodeId, const WorldDab& dab, double texX, double texY,
                            double texSize, RouterSession& session) = 0;

    // The full brush-node path for a dab inside the preview pad (texture
    // resolution, the canvas size, the transform, stampDabOnBrushNode).
    // Returns true and fills `session` when the brush node's session is active
    // afterwards.
    virtual bool StampBrush(std::size_t walkIndex, const WorldDab& dab, double localX, double localY,
                            RouterSession& session) = 0;

    // True once a hook threw: the router stops at once, as handleWorldDab
    // would, and the caller rethrows. Cleared at the start of each dab.
    virtual bool Aborted() const { return false; }
    virtual void ClearAbort() {}
};

class DabRouter {
public:
    DabRouter(CanvasRegistry& canvases, DabRouterHooks& hooks);

    void SetContext(RouterContext context);
    const RouterContext& Context() const { return *_context; }

    // A fresh stroke, or the stroke's end: drop the stamp plans and the solo
    // node (usePainting clears strokeStampPlansRef and strokeSoloNodeRef).
    void ResetStroke();

    // The JS ActiveStrokes keys, mirrored.
    void EngineAdded(const std::string& key);
    void EngineRemoved(const std::string& key);
    void EnginesCleared();

    // handleWorldDab. A hook that throws stops the dab where JS would have
    // stopped; Aborted() then says so, and the caller hands the exception on.
    void Route(const WorldDab& dab);
    bool Aborted() const { return _hooks.Aborted(); }

    // Test probes: how many dabs the router stamped itself, and how many went
    // through the hooks' full paths.
    uint64_t NativeStamps() const { return _nativeStamps; }
    uint64_t HookStamps() const { return _hookStamps; }

private:
    struct Plan {
        bool skip = false;           // a null plan
        ContainTransform tx;
        bool fast = false;           // plan.fast: the session the full path began
        RouterSession session;
    };
    struct Solo {
        RouterNode node;             // the node as it was at promotion
        double nodeW = 0;
        double nodeH = 0;
        bool hasOverlappers = false;
    };
    struct Overlap {
        double localX = 0;
        double localY = 0;
    };

    static bool DabOverlapsNode(double dabX, double dabY, double dabRadius, const RouterNode& node,
                                Overlap& out);
    bool SoloHasOverlappers(const RouterNode& node) const;
    bool EngineActive(const std::string& key) const { return _activeEngines.count(key) != 0; }
    // stampDabOnImageNode for a node whose plan exists and is not null.
    void StampImageNode(const std::string& nodeId, const WorldDab& dab, double localX, double localY);
    // The brush branch of the walk for a dab inside the preview pad.
    void StampBrushNode(std::size_t walkIndex, const RouterNode& node, const WorldDab& dab, double localX,
                        double localY, double previewW, double previewH);

    CanvasRegistry& _canvases;
    DabRouterHooks& _hooks;
    // Shared so a hook that pushes a new context mid-walk cannot free the walk
    // being iterated.
    std::shared_ptr<const RouterContext> _context;
    std::unordered_map<std::string, Plan> _plans;
    std::unordered_map<std::string, RouterSession> _brushSessions;
    std::unique_ptr<Solo> _solo;
    std::unordered_set<std::string> _activeEngines;
    uint64_t _nativeStamps = 0;
    uint64_t _hookStamps = 0;
};

}  // namespace magerie::stroke
