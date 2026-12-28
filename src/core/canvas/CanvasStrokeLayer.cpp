// A stroke buffer made elsewhere: a stroke painted on a 3D model is dabbed on
// a screen canvas and projected into the picture, so the target canvas takes
// its whole in-flight buffer at once (SetStrokeLayer) and keeps its own begin,
// commit and cancel, undo, layers and alpha lock with it.

#include "canvas/Canvas.h"
#include "canvas/CanvasImpl.h"
#include "canvas/StrokeModes.h"
#include "renderer/TextureRegistry.h"

#include <algorithm>

namespace magerie {

std::string Canvas::StrokeLayerTextureId() const {
    return _impl && _impl->strokeInProgress ? _impl->strokeLayer : std::string();
}

bool Canvas::SetStrokeLayer(const std::string& textureId, const std::vector<float>& rects) {
    if (!_impl || !_impl->textureRegistry || !_impl->strokeInProgress || textureId.empty()) return false;
    if (PathDependent(_impl->currentStrokeOpts)) return false;
    auto it = _impl->FindLayer(_impl->currentStrokeLayer);
    if (it == _impl->layers.end()) return false;
    TextureRegistry& tr = *_impl->textureRegistry;
    const std::string copy = tr.CopyTexture(textureId);
    if (copy.empty()) return false;
    if (!_impl->strokeLayer.empty()) tr.ReleaseTexture(_impl->strokeLayer);
    _impl->strokeLayer = copy;
    _impl->pendingDabs.clear();
    _impl->dabBatchBounds = StrokeBounds{};
    StrokeBounds reach;
    for (size_t i = 0; i + 3 < rects.size(); i += 4) {
        const float x0 = rects[i], y0 = rects[i + 1], x1 = rects[i + 2], y1 = rects[i + 3];
        if (!(x1 > x0 && y1 > y0)) continue;
        // A square around the rect's centre reaches every tile under it.
        const float cx = (x0 + x1) * 0.5f, cy = (y0 + y1) * 0.5f;
        const float half = std::max(x1 - x0, y1 - y0) * 0.5f;
        _impl->currentStrokeBounds.include(cx, cy, half);
        reach.include(cx, cy, half);
    }
    if (!reach.any) return true;
    LivePreviewCompositeRect(*_impl, it->textureId, reach.minX, reach.minY, reach.maxX, reach.maxY);
    RefreshMultiLayerCompositeRect(*_impl, reach.minX, reach.minY, reach.maxX, reach.maxY);
    IncludeTimelapseDabDirty(*_impl, reach.minX, reach.minY, 0.0f);
    IncludeTimelapseDabDirty(*_impl, reach.maxX, reach.maxY, 0.0f);
    return true;
}

} // namespace magerie
