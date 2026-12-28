#include "renderer/SceneRenderer.h"
#include "renderer/RenderProfile.h"
#include "elements/Element.h"

namespace magerie {

SceneRenderer::SceneRenderer(IRenderer* renderer, ITextEngine* textEngine)
    : _renderer(renderer), _textEngine(textEngine) {
}

void SceneRenderer::Render(std::shared_ptr<Element> root, const std::function<void(IRenderer&)>& over) {
    if (!root || !_renderer || !_textEngine) return;

    const bool profile = renderprofile::Enabled();
    if (profile) renderprofile::BeginFrame();
    const int64_t t0 = profile ? renderprofile::NowNs() : 0;
    // BeginFrame can fail (device lost / no drawable). Skip the draw walk and
    // EndFrame entirely in that case: on immediate-mode backends the primitives
    // would dereference a null/torn-down render context mid-walk.
    if (!_renderer->BeginFrame()) return;
    _textEngine->BeginFrame();
    const int64_t t1 = renderprofile::NowNs();
    root->Render(*_renderer, *_textEngine);
    if (over) over(*_renderer);
    const int64_t t2 = renderprofile::NowNs();
    _lastWalkUs = (t2 - t1) / 1000;
    _renderer->EndFrame();
    if (profile) {
        auto& f = renderprofile::g_frame;
        f.beginNs = t1 - t0;
        f.walkNs = t2 - t1;
        f.endNs = renderprofile::NowNs() - t2;
    }
}

} // namespace magerie
