#pragma once

#include "renderer/IRenderer.h"
#include "renderer/ITextEngine.h"
#include <cstdint>
#include <functional>
#include <memory>

namespace magerie {

class Element;

class SceneRenderer {
    IRenderer* _renderer = nullptr;
    ITextEngine* _textEngine = nullptr;
    int64_t _lastWalkUs = 0;

public:
    SceneRenderer(IRenderer* renderer, ITextEngine* textEngine);
    ~SceneRenderer() = default;

    // `over`: drawn after the root, in the same frame (the export's cursor).
    void Render(std::shared_ptr<Element> root, const std::function<void(IRenderer&)>& over = nullptr);

    // The last frame's draw walk alone, us: the elements' Render, without
    // BeginFrame's wait for a drawable or EndFrame's commit (and a test's
    // readback). What a frame of the scene itself costs on the CPU.
    int64_t LastWalkUs() const { return _lastWalkUs; }
};

} // namespace magerie
