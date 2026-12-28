// What the canvas shows outside itself: its live revision (moves on each
// change to the composite) and its output picture, the visible layers
// without guides, which a 3D view draws while a stroke runs.

#include "canvas/Canvas.h"
#include "canvas/CanvasImpl.h"
#include "renderer/TextureRegistry.h"

namespace magerie {

uint64_t Canvas::LiveRevision() const {
    return _impl ? _impl->liveRev : 0;
}

std::string Canvas::OutputTextureId() const {
    if (!_impl || !_impl->textureRegistry) return "";
    bool guideShows = false;
    for (const auto& layer : _impl->layers) guideShows = guideShows || (layer.props.visible && layer.props.guide);
    if (!guideShows) return CompositeTextureId();
    const int w = static_cast<int>(_impl->width);
    const int h = static_cast<int>(_impl->height);
    auto& reg = *_impl->textureRegistry;
    if (!_impl->outputTextureId.empty() && (_impl->outputW != w || _impl->outputH != h)) {
        reg.ReleaseTexture(_impl->outputTextureId);
        _impl->outputTextureId.clear();
    }
    if (_impl->outputTextureId.empty()) {
        _impl->outputTextureId = reg.CreateBlankTexture(w, h, 0.0f, 0.0f, 0.0f, 0.0f);
        if (_impl->outputTextureId.empty()) return "";
        _impl->outputW = w;
        _impl->outputH = h;
        _impl->outputRev = ~uint64_t{0};
    }
    if (_impl->outputRev == _impl->liveRev) return _impl->outputTextureId;
    // The stack as the composite sees it, a guide as if hidden (the JS
    // executor's rule: a guide never reaches the node's output).
    static const std::string kNone;
    const auto inputs = BuildCompositeInputsWith(*_impl,
        [](const CanvasImpl::LayerEntry& l) -> const std::string& { return l.props.guide ? kNone : l.DisplayTexture(); });
    if (inputs.empty() || reg.CompositeLayers(inputs, w, h, _impl->outputTextureId, nullptr).empty()) {
        reg.ClearTexture(_impl->outputTextureId, 0.0f, 0.0f, 0.0f, 0.0f);
    }
    _impl->outputRev = _impl->liveRev;
    return _impl->outputTextureId;
}

} // namespace magerie
