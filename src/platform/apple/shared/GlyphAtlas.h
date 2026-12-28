#pragma once

#include <unordered_map>
#include <vector>
#include <cstdint>

#ifdef __OBJC__
#import <Metal/Metal.h>
#import <CoreText/CoreText.h>
#import <CoreGraphics/CoreGraphics.h>
#endif

namespace magerie {

struct GlyphKey {
    uint16_t glyphID;      // CGGlyph
    uintptr_t fontPtr;     // CTFontRef as integer (encodes family+size+weight+style).
                           // RETAINED by GlyphAtlas while the entry lives (#561 M3):
                           // fallback-run fonts (CJK, box-drawing, symbols) are owned
                           // by their dying CTLine, and a recycled address would alias
                           // a stale glyph to a different font without the retain.

    uint8_t halvings = 0;  // raster size asked for: the full one halved this many times

    bool operator==(const GlyphKey& other) const {
        return glyphID == other.glyphID && fontPtr == other.fontPtr && halvings == other.halvings;
    }
};

struct GlyphKeyHash {
    size_t operator()(const GlyphKey& key) const {
        return std::hash<uint32_t>()(key.glyphID | (uint32_t(key.halvings) << 16)) ^
               (std::hash<uintptr_t>()(key.fontPtr) << 1);
    }
};

struct PackedGlyph {
    uint16_t atlasX, atlasY;    // Position in atlas (pixels)
    uint16_t atlasW, atlasH;    // Size in atlas (pixels)
    float bearingX;              // Horizontal offset from pen position to glyph left edge (points)
    float bearingY;              // Vertical offset from baseline to glyph top edge (points)
    uint8_t pageIndex;           // Which atlas page
    float pixelsPerPoint;        // Raster scale of this bitmap: its size in points is atlasW / pixelsPerPoint
};

struct AtlasPage {
    void* texture;          // id<MTLTexture>, RGBA8Unorm, _pageSize x _pageSize
    int width, height;
    int shelfY;             // Y position of current shelf top (pixels)
    int shelfHeight;        // Height of current shelf (pixels)
    int cursorX;            // X position within current shelf (pixels)
    uint64_t lastUse;       // monotonic use stamp (bumped on every glyph hit/insert);
                            // eviction picks the page with the smallest stamp (#561 M2)
};

class GlyphAtlas {
public:
    GlyphAtlas(void* device, float rasterScale);
    ~GlyphAtlas();

    // Look up or rasterize a glyph. Returns pointer to packed glyph info.
    // font is a CTFontRef. `halvings` asks for a bitmap at the raster scale
    // halved that many times (large text shown small); a glyph that would not
    // fit a page is halved further by itself.
    const PackedGlyph* GetGlyph(uint16_t glyphID, void* font, int halvings = 0);

    // Pixels a point of a full-size bitmap has.
    float GetRasterScale() const { return _rasterScale; }

    // A new frame: nothing pending draws from pages evicted before it, so
    // their textures go.
    void BeginFrame() { ReleaseRetired(); }

    // Get the Metal texture for a given atlas page
    void* GetPageTexture(uint8_t pageIndex) const;

    // Get atlas page dimensions (for UV calculation)
    int GetPageWidth() const { return _pageSize; }
    int GetPageHeight() const { return _pageSize; }

    // Clear entire atlas (called on content scale change). Releases the
    // retained fonts and resets pack/eviction state.
    void Clear();

    // Stats
    size_t GetGlyphCount() const { return _glyphMap.size(); }
    size_t GetPageCount() const { return _pages.size(); }
    uint64_t GetEvictionCount() const { return _evictionCount; }

    // Test-only: rebuild with a small page size / page cap so eviction is
    // reachable in-suite. Clears everything. See ITextEngine::DebugConfigureGlyphAtlas.
    void DebugConfigure(int pageSize, int maxPages);

private:
    void* _device;              // id<MTLDevice>
    float _rasterScale;         // 2.0 * contentScale

    std::vector<AtlasPage> _pages;
    // Evicted pages' textures, held until the next frame for the quads not
    // yet handed to an encoder.
    std::vector<void*> _retired;
    std::unordered_map<GlyphKey, PackedGlyph, GlyphKeyHash> _glyphMap;

    int _pageSize = DEFAULT_PAGE_SIZE;
    int _maxPages = DEFAULT_MAX_PAGES;
    size_t _packPage = 0;       // page new glyphs currently pack into
    uint64_t _useCounter = 0;   // monotonic clock feeding AtlasPage.lastUse
    uint64_t _evictionCount = 0;

    // Rasterize a single glyph and pack into atlas
    PackedGlyph RasterizeGlyph(uint16_t glyphID, void* font, int halvings);

    // Find space in atlas using shelf packing. Tries the current pack page,
    // then any other page with room, then a new page, then evicts the
    // least-recently-used page (#561 M2 - the old fixed-victim eviction
    // degenerated to one live glyph once all pages filled).
    bool PackRect(int pixelW, int pixelH, uint16_t& outX, uint16_t& outY, uint8_t& outPage);

    // Shelf-pack into one specific page. Returns false if it doesn't fit.
    bool TryPackInPage(size_t pageIdx, int pixelW, int pixelH,
                       uint16_t& outX, uint16_t& outY, uint8_t& outPage);

    // Evict every glyph on one page and reset its shelf state. The page gets
    // a new texture: quads recorded earlier in this frame, and frames the GPU
    // still has, draw from the old one (#1508).
    void EvictPage(size_t pageIdx);

    // Create a new atlas page texture
    void CreatePage();
    void* NewPageTexture() const;
    void ReleaseRetired();

    static constexpr int DEFAULT_PAGE_SIZE = 2048;
    static constexpr int GLYPH_PADDING = 2;       // Pixels between glyphs for sampling margin
    static constexpr int DEFAULT_MAX_PAGES = 8;   // Max atlas pages (128MB total)
};

} // namespace magerie
