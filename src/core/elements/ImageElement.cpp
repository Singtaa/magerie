#include "elements/ImageElement.h"
#include "renderer/RenderProfile.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"
#include "async/DecodedImage.h"
#include <algorithm>

namespace magerie {

std::atomic<int64_t> ImageElement::s_liveElements{0};
std::atomic<int64_t> ImageElement::s_liveOwnedTextures{0};

ImageElement::~ImageElement() {
    // Cancel any in-flight async load to prevent completion from running on freed element
    if (_loadingToken) _loadingToken->store(true);
    ReleaseTexture();
    s_liveElements.fetch_sub(1, std::memory_order_relaxed);
}

void ImageElement::SetSource(const std::string& source, IRenderer& renderer) {
    if (_source == source && _textureId.empty()) return;

    ReleaseTexture();
    _source = source;
    _textureId.clear();
    _renderer = &renderer;
    _ownsTexture = true;

    if (!source.empty()) {
        _texture = renderer.LoadImageFromFile(source);
        if (_texture) {
            s_liveOwnedTextures.fetch_add(1, std::memory_order_relaxed);
            _textureSize = renderer.GetTextureSize(_texture);
        }
    }
    MarkRenderDirty();
}

void ImageElement::SetSourceAsync(const std::string& source, IRenderer& renderer, TaskQueue& taskQueue) {
    if (_source == source && _textureId.empty() && !_loading) return;

    // Cancel any in-flight load
    if (_loadingToken) _loadingToken->store(true);

    ReleaseTexture();
    _source = source;
    _textureId.clear();
    _renderer = &renderer;
    _ownsTexture = true;
    _loading = true;

    auto cancel = MakeCancelToken();
    _loadingToken = cancel;
    // The old picture is gone now; the upload lands through a task
    // completion, which marks the new one below (#940).
    MarkRenderDirty();

    auto* self = this;
    auto* rendererPtr = &renderer;

    taskQueue.Submit<DecodedImage>(
        [rendererPtr, source]() -> DecodedImage {
            return rendererPtr->DecodeImageFromFile(source);
        },
        [self, rendererPtr](DecodedImage decoded) {
            self->_loading = false;
            if (!decoded.valid()) return;
            void* texture = rendererPtr->UploadTexture(decoded);
            if (texture) {
                s_liveOwnedTextures.fetch_add(1, std::memory_order_relaxed);
                self->_texture = texture;
                self->_textureSize = Size{(float)decoded.width, (float)decoded.height};
                self->_ownsTexture = true;
                self->MarkRenderDirty();
            }
        },
        cancel,
        "image-decode-upload"
    );
}

void ImageElement::SetImageData(const uint8_t* data, size_t length, IRenderer& renderer) {
    ReleaseTexture();
    _source.clear();
    _textureId.clear();
    _renderer = &renderer;
    _ownsTexture = true;

    if (data && length > 0) {
        _texture = renderer.LoadImageFromData(data, length);
        if (_texture) {
            s_liveOwnedTextures.fetch_add(1, std::memory_order_relaxed);
            _textureSize = renderer.GetTextureSize(_texture);
        }
    }
    MarkRenderDirty();
}

void ImageElement::SetTexture(void* texture, Size size, IRenderer& renderer) {
    ReleaseTexture();
    _source.clear();
    _textureId.clear();
    _renderer = &renderer;
    _texture = texture;
    _textureSize = size;
    _ownsTexture = true;
    if (texture) s_liveOwnedTextures.fetch_add(1, std::memory_order_relaxed);
    MarkRenderDirty();
}

void ImageElement::SetTextureId(const std::string& textureId, TextureRegistry& registry) {
    if (_textureId == textureId && !_ownsTexture) return;

    ReleaseTexture();
    _source.clear();
    _textureId = textureId;
    _ownsTexture = false;  // Registry owns this texture
    _registry = &registry;  // Cache for re-validation at render time

    if (!textureId.empty()) {
        _texture = registry.GetTexture(textureId);
        if (_texture) {
            int width = 0, height = 0;
            registry.GetTextureInfo(textureId, width, height);
            _textureSize = Size(static_cast<float>(width), static_cast<float>(height));
        }
    }
    MarkRenderDirty();
}

void ImageElement::ReleaseTexture() {
    if (_texture && _renderer && _ownsTexture) {
        _renderer->ReleaseTexture(_texture);
        s_liveOwnedTextures.fetch_sub(1, std::memory_order_relaxed);
    }
    _texture = nullptr;
    _textureSize = Size();
    _textureId.clear();
    _registry = nullptr;
}

Rect ImageElement::CalculateDrawRect(const Rect& bounds) const {
    if (!_texture || _textureSize.width <= 0 || _textureSize.height <= 0) {
        return bounds;
    }

    float imageAspect = _textureSize.width / _textureSize.height;
    float boundsAspect = bounds.width / bounds.height;

    switch (_resizeMode) {
        case ImageResizeMode::Stretch:
            return bounds;

        case ImageResizeMode::Center: {
            float x = bounds.x + (bounds.width - _textureSize.width) / 2;
            float y = bounds.y + (bounds.height - _textureSize.height) / 2;
            return Rect(x, y, _textureSize.width, _textureSize.height);
        }

        case ImageResizeMode::Contain: {
            float scale;
            if (imageAspect > boundsAspect) {
                // Image is wider - fit to width
                scale = bounds.width / _textureSize.width;
            } else {
                // Image is taller - fit to height
                scale = bounds.height / _textureSize.height;
            }
            // Cap at intrinsic size - never upscale
            if (scale > 1.0f) scale = 1.0f;
            float w = _textureSize.width * scale;
            float h = _textureSize.height * scale;
            float x = bounds.x + (bounds.width - w) / 2;
            float y = bounds.y + (bounds.height - h) / 2;
            return Rect(x, y, w, h);
        }

        case ImageResizeMode::Cover:
        default: {
            float scale;
            if (imageAspect > boundsAspect) {
                // Image is wider - fit to height, crop width
                scale = bounds.height / _textureSize.height;
            } else {
                // Image is taller - fit to width, crop height
                scale = bounds.width / _textureSize.width;
            }
            float w = _textureSize.width * scale;
            float h = _textureSize.height * scale;
            float x = bounds.x + (bounds.width - w) / 2;
            float y = bounds.y + (bounds.height - h) / 2;
            return Rect(x, y, w, h);
        }
    }
}

void ImageElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Image);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing
    renderer.PushOpacity(_opacity);

    const Rect& rect = GetLayoutRect();
    renderer.PushTransform(_transform, rect);

    // Re-validate registry textures every frame: the raw pointer may be stale
    // if the texture was released (OutputCache eviction, undo, pipeline
    // re-execution) between the last SetTextureId call and this render frame.
    //
    // No `_texture &&` guard here — the lookup must also fire when _texture is
    // null. Two failure modes the guard caused:
    //   1. SetTextureId arrived while the registry didn't yet have the id
    //      (race during undo→redo execution scheduling). _texture stayed null;
    //      with the guard, no later render ever retried, even after the
    //      registry refilled.
    //   2. An earlier render's validation observed a transient null (texture
    //      released-and-reallocated within a frame). _texture became null
    //      and never recovered, because SetTextureId at line 95 early-returns
    //      when `_textureId == textureId && !_ownsTexture`, so re-pushing
    //      the same id from JS didn't re-acquire either.
    if (!_ownsTexture && _registry && !_textureId.empty()) {
        void* current = _registry->GetTexture(_textureId);
        if (current != _texture) {
            _texture = current;
            // Texture became available — pick up its dimensions so
            // CalculateDrawRect has the real aspect ratio.
            if (current) {
                int width = 0, height = 0;
                _registry->GetTextureInfo(_textureId, width, height);
                _textureSize = Size(static_cast<float>(width), static_cast<float>(height));
            }
        }
    }


    if (_texture) {
        // For cover mode with rounded corners, we need clipping
        bool needsClip = (_resizeMode == ImageResizeMode::Cover) && _cornerRadius > 0;

        if (needsClip) {
            renderer.PushRoundedClip(rect, _cornerRadius);
        }

        Rect drawRect = CalculateDrawRect(rect);
        // The transparency checker (#1274), in the same rect and under the
        // texture: a cell is cellSize texture pixels on each axis.
        if (_checker.cellSize > 0.0f && _textureSize.width > 0.0f && _textureSize.height > 0.0f) {
            renderer.FillCheckerRect(drawRect,
                                     _checker.cellSize * drawRect.width / _textureSize.width,
                                     _checker.cellSize * drawRect.height / _textureSize.height,
                                     _checker.light, _checker.dark);
        }
        renderer.DrawTexturedQuad(drawRect, _texture, _tintColor, _luminanceAsAlpha, _filter);

        if (needsClip) {
            renderer.PopRoundedClip();
        }
    }

    // Render children (if any)
    for (auto& child : GetPaintOrderedChildren()) {
        child->Render(renderer, textEngine);
    }

    renderer.PopTransform();
    renderer.PopOpacity();
}

} // namespace magerie
