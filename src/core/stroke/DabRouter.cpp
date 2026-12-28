#include "stroke/DabRouter.h"

#include "canvas/Canvas.h"
#include "canvas/CanvasRegistry.h"
#include "JsMath.h"

#include <utility>

// Every expression below is the JS one in the JS order (src/core/stroke/
// README.md, "Byte-exact rules"); the comments name the JS each block ports.

namespace magerie::stroke {

namespace {

struct AABB {
    double minX;
    double minY;
    double maxX;
    double maxY;
};

// dabRouting.ts nodeWorldAABB.
AABB NodeWorldAABB(const RouterNode& n) {
    const double w = n.w;
    const double h = n.h;
    const double rot = n.rotation;
    if (rot == 0) return { n.x, n.y, n.x + w, n.y + h };
    const double cx = n.x + w / 2;
    const double cy = n.y + h / 2;
    const double c = jsmath::Abs(jsmath::Cos(rot));
    const double s = jsmath::Abs(jsmath::Sin(rot));
    const double hw = (w * c + h * s) / 2;
    const double hh = (w * s + h * c) / 2;
    return { cx - hw, cy - hh, cx + hw, cy + hh };
}

// NativeStrokeSession.dab -> the canvas binding's `dab`: the texture-space
// dab, the wet terms rescaled by scaleWetTerms (wetMix.ts), then the binding's
// double-to-float casts.
DabOpts ToDabOpts(const WorldDab& dab, double texX, double texY, double texSize) {
    DabOpts d;
    d.worldX = static_cast<float>(texX);
    d.worldY = static_cast<float>(texY);
    d.radius = static_cast<float>(texSize);
    d.opacity = static_cast<float>(dab.dabOpacity);
    d.rotation = static_cast<float>(dab.rotation);
    d.roundness = static_cast<float>(dab.roundness);
    d.finalFire = dab.final;
    if (dab.hasWet) {
        const double k = dab.size > 0 ? texSize / dab.size : 1;
        double blurRadius = dab.wet.blurRadius;
        if (!(k == 1 || dab.wet.blurRadius == 0)) blurRadius = dab.wet.blurRadius * k;
        d.wetPull = static_cast<float>(dab.wet.pull);
        d.wetDeposit = static_cast<float>(dab.wet.deposit);
        d.wetBlurRadius = static_cast<float>(blurRadius);
    }
    return d;
}

// The canvas handle's cached `width` / `height` (an int32 JS number).
double HandleDim(uint32_t v) {
    return static_cast<double>(static_cast<int32_t>(v));
}

}  // namespace

ContainTransform ComputeContainTransform(double containerWidth, double containerHeight,
                                         double canvasWidth, double canvasHeight) {
    const double fitScale = jsmath::Min(containerWidth / canvasWidth, containerHeight / canvasHeight);
    const double scale = jsmath::Min(fitScale, 1.0);
    const double visibleWidth = canvasWidth * scale;
    const double visibleHeight = canvasHeight * scale;
    ContainTransform t;
    t.scale = scale;
    t.offsetX = (containerWidth - visibleWidth) / 2;
    t.offsetY = (containerHeight - visibleHeight) / 2;
    return t;
}

DabRouter::DabRouter(CanvasRegistry& canvases, DabRouterHooks& hooks)
    : _canvases(canvases), _hooks(hooks), _context(std::make_shared<const RouterContext>()) {}

void DabRouter::SetContext(RouterContext context) {
    _context = std::make_shared<const RouterContext>(std::move(context));
}

void DabRouter::ResetStroke() {
    _plans.clear();
    _brushSessions.clear();
    _solo.reset();
}

void DabRouter::EngineAdded(const std::string& key) {
    _activeEngines.insert(key);
}

void DabRouter::EngineRemoved(const std::string& key) {
    _activeEngines.erase(key);
}

void DabRouter::EnginesCleared() {
    _activeEngines.clear();
}

// usePainting dabOverlapsNode.
bool DabRouter::DabOverlapsNode(double dabX, double dabY, double dabRadius, const RouterNode& node,
                                Overlap& out) {
    const double nodeW = node.w;
    const double nodeH = node.h;

    double localX = dabX - node.x;
    double localY = dabY - node.y;

    const double rotation = node.rotation;
    if (rotation != 0) {
        const double cx = nodeW / 2;
        const double cy = nodeH / 2;
        const double dx = localX - cx;
        const double dy = localY - cy;
        const double c = jsmath::Cos(-rotation);
        const double s = jsmath::Sin(-rotation);
        localX = cx + dx * c - dy * s;
        localY = cy + dx * s + dy * c;
    }

    if (localX >= -dabRadius && localX <= nodeW + dabRadius
        && localY >= -dabRadius && localY <= nodeH + dabRadius) {
        out.localX = localX;
        out.localY = localY;
        return true;
    }
    return false;
}

// dabRouting.ts soloNodeHasOverlappers, over the walk list: the walk holds
// every paintable node of the current node list (its brush node, if any, is
// never paintable).
bool DabRouter::SoloHasOverlappers(const RouterNode& node) const {
    const AABB a = NodeWorldAABB(node);
    for (const RouterNode& n : _context->walk) {
        if (n.id == node.id || n.kind != RouterNode::Kind::Image) continue;
        const AABB b = NodeWorldAABB(n);
        if (a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY) return true;
    }
    return false;
}

// stampDabOnImageNode: the plan's fast session while it is active, else the
// full path in JS (which may begin the session and hand it back).
void DabRouter::StampImageNode(const std::string& nodeId, const WorldDab& dab, double localX,
                               double localY) {
    auto it = _plans.find(nodeId);
    const Plan& plan = it->second;
    // plan.tx.toTexture / containerSizeToTexture.
    const double texX = (localX - plan.tx.offsetX) / plan.tx.scale;
    const double texY = (localY - plan.tx.offsetY) / plan.tx.scale;
    const double texSize = _context->pixelSized ? dab.size / 2 : dab.size / plan.tx.scale;
    if (plan.fast && EngineActive(plan.session.trackingKey)) {
        if (Canvas* canvas = _canvases.Get(plan.session.canvasId)) canvas->Dab(ToDabOpts(dab, texX, texY, texSize));
        _nativeStamps++;
        return;
    }
    // A hook may reset the stroke: hold the id, look the plan up again after.
    const std::string id = nodeId;
    RouterSession session;
    _hookStamps++;
    const bool active = _hooks.StampImage(id, dab, texX, texY, texSize, session);
    if (!active || _hooks.Aborted()) return;
    auto again = _plans.find(id);
    if (again == _plans.end()) return;
    again->second.fast = true;
    again->second.session = std::move(session);
}

// The walk's brush branch: the preview session's canvas while it is active
// (the transform from the canvas's live size, as JS reads it per dab), else
// the full path in JS.
void DabRouter::StampBrushNode(std::size_t walkIndex, const RouterNode& node, const WorldDab& dab,
                               double localX, double localY, double previewW, double previewH) {
    auto it = _brushSessions.find(node.id);
    if (it != _brushSessions.end() && EngineActive(it->second.trackingKey)) {
        if (Canvas* canvas = _canvases.Get(it->second.canvasId)) {
            const ContainTransform tx = ComputeContainTransform(previewW, previewH, HandleDim(canvas->Width()),
                                                                HandleDim(canvas->Height()));
            const double texX = (localX - tx.offsetX) / tx.scale;
            const double texY = (localY - tx.offsetY) / tx.scale;
            const double texSize = _context->pixelSized ? dab.size / 2 : dab.size / tx.scale;
            canvas->Dab(ToDabOpts(dab, texX, texY, texSize));
            _nativeStamps++;
            return;
        }
    }
    const std::string id = node.id;
    RouterSession session;
    _hookStamps++;
    if (_hooks.StampBrush(walkIndex, dab, localX, localY, session) && !_hooks.Aborted()) {
        _brushSessions[id] = std::move(session);
    }
}

// handleWorldDab.
void DabRouter::Route(const WorldDab& dab) {
    // Held for the whole dab: a hook that pushes a new context cannot free
    // the walk below.
    const std::shared_ptr<const RouterContext> context = _context;
    _hooks.ClearAbort();
    if (!context->hasSettings) return;

    // Solo-node fast path: identical result to the walk when the dab is
    // provably contained in the one node the stroke is on.
    if (!context->recording && _solo && !_solo->hasOverlappers) {
        const Solo& solo = *_solo;
        Overlap ov;
        if (DabOverlapsNode(dab.x, dab.y, dab.size, solo.node, ov)
            && ov.localX >= dab.size && ov.localY >= dab.size
            && ov.localX <= solo.nodeW - dab.size && ov.localY <= solo.nodeH - dab.size) {
            auto it = _plans.find(solo.node.id);
            if (it != _plans.end()) {
                if (it->second.skip) return;  // solo node unpaintable this stroke
                StampImageNode(solo.node.id, dab, ov.localX, ov.localY);
                return;
            }
            // no plan yet: fall through to the walk
        }
    }

    std::size_t hitImageCount = 0;
    std::size_t hitIndex = 0;

    for (std::size_t i = 0; i < context->walk.size(); i++) {
        const RouterNode& node = context->walk[i];

        // Brush node preview canvas (the walk holds only the recording one).
        if (node.kind == RouterNode::Kind::Brush) {
            const double nodeW = node.w;
            const double previewPad = node.previewPad;
            const double headerOffset = node.headerOffset;
            const double previewW = nodeW - previewPad * 2;
            const double localX = dab.x - node.x - previewPad;
            const double localY = dab.y - node.y - headerOffset;
            const double dabR = dab.size;
            if (localX < -dabR || localX > previewW + dabR
                || localY < -dabR || localY > context->brushPreviewHeight + dabR) continue;
            StampBrushNode(i, node, dab, localX, localY, previewW, context->brushPreviewHeight);
            return;
        }

        // Image node painting.
        Overlap overlap;
        if (!DabOverlapsNode(dab.x, dab.y, dab.size, node, overlap)) continue;

        hitImageCount++;
        hitIndex = i;

        auto it = _plans.find(node.id);
        if (it == _plans.end()) {
            Plan plan;
            plan.skip = !_hooks.BuildPlan(i, dab, plan.tx);
            if (_hooks.Aborted()) return;
            it = _plans.insert_or_assign(node.id, std::move(plan)).first;
        }
        if (it->second.skip) continue;

        StampImageNode(node.id, dab, overlap.localX, overlap.localY);
        if (_hooks.Aborted()) return;
    }

    // Solo bookkeeping: promote when this dab hit exactly one image node;
    // demote on multi-node hits. A zero-hit dab keeps the current solo.
    if (!_context->recording) {
        if (hitImageCount == 1) {
            const RouterNode& hit = context->walk[hitIndex];
            if (!_solo || _solo->node.id != hit.id) {
                auto solo = std::make_unique<Solo>();
                solo->node = hit;
                solo->nodeW = hit.w;
                solo->nodeH = hit.h;
                solo->hasOverlappers = SoloHasOverlappers(hit);
                _solo = std::move(solo);
            }
        } else if (hitImageCount > 1) {
            _solo.reset();
        }
    }
}

}  // namespace magerie::stroke
