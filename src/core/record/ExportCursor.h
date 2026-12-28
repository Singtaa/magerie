#pragma once

// The cursor in a replay's video (docs/design/record-mode.md section 5).
// The window capture leaves the OS cursor out, so while an export runs the
// app draws the cursor itself over its frame, after the UI: the one the
// replayed app shows at that moment, at the replayed pointer. It resolves it
// as the platforms do (Resolve: the override, else the hover style, else the
// app's own bitmap, the brush outline, else the arrow; "none" hides it), the
// app's bitmap is the one it gave the OS (setCustomCursor, at the live brush
// size and shape), and a named style is the OS's own cursor image at the
// backing scale with its hotspot (the platform's SystemImages). One path for
// every platform: the platforms only supply their cursors' images.
//
// A drag from another app (input/ExternalDrag.h) is the OS's to draw: the
// items' images under the pointer, the arrow with the operation's badge
// ("drag-copy", "drag-link", else "drag", the plain arrow) and, for more
// than one item, the count ("drag-count:<n>"). DrawDrag draws the same from
// what the take recorded; the badge images are the platform's too.

#include "input/ExternalDrag.h"

#include <chrono>
#include <cstdint>
#include <functional>
#include <map>
#include <string>
#include <vector>

namespace magerie {

class IRenderer;

struct CursorImage {
    std::vector<uint8_t> rgba;  // row-major, top row first
    bool premultiplied = false;  // else straight alpha
    int width = 0, height = 0;
    float hotX = 0, hotY = 0;   // pixels from the top left
    float scale = 1;            // pixels a point
};

class ExportCursor {
public:
    // The OS cursor for a style ("default" is the arrow) at `scale` pixels a
    // point; false when the platform has none for it.
    using SystemImages = std::function<bool(const std::string& style, float scale, CursorImage* out)>;

    ExportCursor() = default;
    ExportCursor(const ExportCursor&) = delete;
    ExportCursor& operator=(const ExportCursor&) = delete;

    void SetSystemImages(SystemImages images) { _systemImages = std::move(images); }

    // The cursor a platform shows for the app's cursor state:
    // "none", "custom" (the app's bitmap) or a style name ("default": the
    // arrow). WindowsWindow.cpp's ResolveCursorForCurrentState and
    // Window.mm's cursor callback resolve the same way.
    static std::string Resolve(const std::string& override, const std::string& hover, bool hasCustom);

    // The app's bitmap as it gave the OS (null clears), `scale` pixels a point.
    void SetCustom(const uint8_t* rgba, int width, int height, int hotX, int hotY, float scale);
    bool HasCustom() const { return _custom.width > 0; }

    // Draw cursor `kind` (Resolve's) with its hotspot at (x, y) points, in a
    // frame being drawn. Textures are made once a kind and kept. A kind whose
    // image could not be had (the platform gave none, or the upload failed) is
    // asked for again a frame at most every kSystemRetry, never kept as
    // missing: a one-off failure under load would lose that cursor for the
    // rest of the export (#1166).
    void Draw(IRenderer& renderer, const std::string& kind, float x, float y, float backingScale);

    // A drag's items' images, from its enter (null clears them).
    void SetDrag(const std::vector<ExternalDragImage>* images);
    // The cursor kind a drag shows for its operation.
    static std::string DragKind(const std::string& op);
    // Draw a drag at the pointer (x, y): the items, the arrow with its
    // badge, the count when more than one.
    void DrawDrag(IRenderer& renderer, const std::string& op, int count, float x, float y, float backingScale);
    // The textures go (before the renderer does).
    void Release(IRenderer& renderer);

    // Test seam (#1166): the images kept so far go at the next draw, and the
    // platform's next `n` image calls answer as if it had none.
    void FailSystemImagesForTests(int n) {
        _failSystemImagesForTests = n;
        _dropSystemForTests = true;
    }

    // What the last Draw drew: its kind, at which pointer, the image's rect
    // (points) and the app bitmap's generation (it counts SetCustom calls).
    // For the frame loop (a frame when the kind, pointer or bitmap changes)
    // and tests.
    struct Drawn {
        std::string kind;
        bool drawn = false;  // false: none, or no image for the kind
        float pointerX = 0, pointerY = 0;
        float x = 0, y = 0, width = 0, height = 0;
        uint64_t customGeneration = 0;
        int customWidth = 0;
        // A drag: its items drawn, its count, and the count badge's rect.
        int dragItems = 0, dragCount = 0;
        bool badge = false;
        float badgeX = 0, badgeY = 0, badgeWidth = 0, badgeHeight = 0;
        float itemX = 0, itemY = 0, itemWidth = 0, itemHeight = 0;  // the first item
        uint64_t dragGeneration = 0;
    };
    const Drawn& LastDrawn() const { return _drawn; }
    // A frame since the last Draw would draw something else.
    bool Differs(const std::string& kind, float x, float y) const {
        return kind != _drawn.kind || x != _drawn.pointerX || y != _drawn.pointerY || _customGeneration != _drawn.customGeneration ||
               _dragGeneration != _drawn.dragGeneration;
    }
    void Forget() { _drawn = Drawn(); }
    uint64_t CustomGeneration() const { return _customGeneration; }
    // LastDrawn as {"kind","drawn","pointerX","pointerY","x","y","width",
    // "height","customWidth","customGeneration","dragItems","dragCount",
    // "badge","badgeX","badgeY","badgeWidth","badgeHeight","itemX","itemY",
    // "itemWidth","itemHeight"} (tests).
    std::string DrawnJson() const;

private:
    struct Texture {
        void* texture = nullptr;
        int width = 0, height = 0;
        float hotX = 0, hotY = 0, scale = 1;
    };
    bool Upload(IRenderer& renderer, const CursorImage& image, Texture* out);
    // The platform's image for `kind` at `scale`, made once and kept.
    const Texture* SystemTexture(IRenderer& renderer, const std::string& kind, float scale);
    // Draw `t` with its hotspot at (x, y), on whole device pixels; its rect.
    void DrawAt(IRenderer& renderer, const Texture& t, float x, float y, float backingScale, float* left, float* top, float* w, float* h);

    SystemImages _systemImages;
    CursorImage _custom;
    uint64_t _customGeneration = 0;
    Texture _customTexture;
    uint64_t _customTextureGeneration = 0;
    std::map<std::string, Texture> _system;  // by style and scale
    // A style and scale whose image was not had: when it was last asked for,
    // and whether that was said on stderr (once a key).
    struct Missing {
        std::chrono::steady_clock::time_point askedAt;
        bool said = false;
    };
    std::map<std::string, Missing> _systemMissing;
    static constexpr std::chrono::milliseconds kSystemRetry{250};
    int _failSystemImagesForTests = 0;
    bool _dropSystemForTests = false;
    struct DragItem {
        CursorImage image;
        float x = 0, y = 0, w = 0, h = 0;
        Texture texture;
    };
    std::vector<DragItem> _dragItems;
    uint64_t _dragGeneration = 0;
    std::vector<void*> _staleDragTextures;  // released at the next draw
    Drawn _drawn;
};

}  // namespace magerie
