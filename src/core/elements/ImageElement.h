#pragma once

#include "elements/Element.h"
#include "async/TaskQueue.h"
#include <atomic>
#include <cstdint>
#include <string>

namespace magerie {

class IRenderer;
class TextureRegistry;

class ImageElement : public Element {
public:
    // The transparency checker under the texture (#1274): cells `cellSize`
    // texture pixels square (0 = none), in the texture's own draw rect, so
    // they scale with the image as a checkerboard texture at its resolution
    // would. Drawn by the renderer, no texture.
    struct TransparencyChecker {
        float cellSize = 0.0f;
        Color light = Color::White();
        Color dark = Color::White();
        bool operator==(const TransparencyChecker&) const = default;
    };

private:
    std::string _source;
    std::string _textureId;  // Texture ID from registry (optional)
    void* _texture = nullptr;
    Size _textureSize;
    ImageResizeMode _resizeMode = ImageResizeMode::Cover;
    Color _tintColor = Color::White();
    float _cornerRadius = 0.0f;
    bool _luminanceAsAlpha = false;
    TextureFilter _filter = TextureFilter::Default;
    TransparencyChecker _checker;
    IRenderer* _renderer = nullptr;  // Cached for texture management
    TextureRegistry* _registry = nullptr;  // Cached for texture re-validation at render time
    bool _ownsTexture = true;  // False when texture is from registry
    CancelToken _loadingToken;  // Cancel in-flight async load
    bool _loading = false;

    // Live counts (#1274): Image elements alive, and the textures they own
    // (a decoded source, generated noise or a gradient; not a registry texture
    // named by textureId). magerie._imageElementCountsForTests reads them.
    static std::atomic<int64_t> s_liveElements;
    static std::atomic<int64_t> s_liveOwnedTextures;

public:
    struct LiveCounts { int64_t elements = 0; int64_t ownedTextures = 0; };
    static LiveCounts GetLiveCounts() {
        return { s_liveElements.load(std::memory_order_relaxed), s_liveOwnedTextures.load(std::memory_order_relaxed) };
    }

    ImageElement() { s_liveElements.fetch_add(1, std::memory_order_relaxed); }
    ~ImageElement() override;
    ElementKind GetKind() const override { return ElementKind::Image; }

    // Source path or URL (synchronous)
    void SetSource(const std::string& source, IRenderer& renderer);
    // Source path (async — decode on worker, upload on main thread)
    void SetSourceAsync(const std::string& source, IRenderer& renderer, TaskQueue& taskQueue);
    const std::string& GetSource() const { return _source; }

    // Load from raw image data (PNG, JPEG, etc.)
    void SetImageData(const uint8_t* data, size_t length, IRenderer& renderer);

    // Set a pre-generated texture directly (takes ownership)
    void SetTexture(void* texture, Size size, IRenderer& renderer);

    // Set texture by ID from registry (does NOT take ownership)
    void SetTextureId(const std::string& textureId, TextureRegistry& registry);

    // Resize mode
    void SetResizeMode(ImageResizeMode mode) { SetPainted(_resizeMode, mode); }
    ImageResizeMode GetResizeMode() const { return _resizeMode; }

    // Tint color (multiplied with image)
    void SetTintColor(const Color& color) { SetPainted(_tintColor, color); }
    const Color& GetTintColor() const { return _tintColor; }

    // Corner radius (for rounded images)
    void SetCornerRadius(float radius) { SetPainted(_cornerRadius, radius); }
    float GetCornerRadius() const { return _cornerRadius; }

    // Luminance-as-alpha mode (uses red channel as alpha, for brush shape textures)
    void SetLuminanceAsAlpha(bool enabled) { SetPainted(_luminanceAsAlpha, enabled); }
    bool GetLuminanceAsAlpha() const { return _luminanceAsAlpha; }

    // Magnification filter (#336). Default = bilinear; Pixelated = crisp pixels
    // when magnified past threshold (board image-node display uses this).
    void SetFilter(TextureFilter filter) { SetPainted(_filter, filter); }
    TextureFilter GetFilter() const { return _filter; }

    void SetTransparencyChecker(const TransparencyChecker& checker) { SetPainted(_checker, checker); }
    const TransparencyChecker& GetTransparencyChecker() const { return _checker; }

    // Check if image is loaded
    bool IsLoaded() const { return _texture != nullptr; }
    bool IsLoading() const { return _loading; }

    // Get intrinsic image size
    Size GetImageSize() const { return _textureSize; }

    // Get current texture handle (for blending operations)
    void* GetTexture() const { return _texture; }

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;

private:
    void ReleaseTexture();
    Rect CalculateDrawRect(const Rect& bounds) const;
};

} // namespace magerie
