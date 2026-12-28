#pragma once

#include "renderer/ITextEngine.h"
#include <unordered_map>
#include <list>
#include <string>
#include <memory>

#ifdef __OBJC__
#import <Metal/Metal.h>
#import <CoreText/CoreText.h>
#import <CoreGraphics/CoreGraphics.h>
#else
typedef void* id;
typedef void* CTFontRef;
typedef void* CGContextRef;
#endif

namespace magerie {

class MetalRenderer;
class GlyphAtlas;

class CoreTextEngine : public ITextEngine {
    void* _device;  // id<MTLDevice>

    // Font cache
    struct FontKey {
        std::string family;
        float size;
        FontWeight weight;
        FontStyle fontStyle;

        bool operator==(const FontKey& other) const {
            return family == other.family && size == other.size && weight == other.weight && fontStyle == other.fontStyle;
        }
    };

    struct FontKeyHash {
        std::size_t operator()(const FontKey& key) const {
            return std::hash<std::string>()(key.family) ^
                   (std::hash<float>()(key.size) << 1) ^
                   (std::hash<int>()(static_cast<int>(key.weight)) << 2) ^
                   (std::hash<int>()(static_cast<int>(key.fontStyle)) << 3);
        }
    };

    std::unordered_map<FontKey, void*, FontKeyHash> _fontCache;  // CTFontRef cache

    // Texture cache for rendered text
    struct TextureCacheKey {
        std::string text;
        std::string fontFamily;
        float fontSize;
        FontWeight weight;
        FontStyle fontStyle;
        float maxWidth;  // 0 means no wrapping
        int numberOfLines;  // 0 = unlimited
        TextOverflowMode overflow;
        float letterSpacing;
        float lineHeight;
        uint8_t textDecoration;
        uint32_t colorHash;  // Hash of base text color (distinguishes shadow from foreground)
        TextAlign textAlign;  // Aligned text renders through a different (full-width) raster
        // capTrim selects the draw-time vertical shift (halfLeadingY), which
        // is STORED in the cache entry. Without it in the key, a cap-trim and
        // a trim-none render of the same string shared one entry and the
        // second drew with the first one's shift - segment-bg BodyText pills
        // rode ~3px high whenever a cap-trim twin rendered first (ui-audit
        // TB5c, user-reported).
        bool capTrim;
        // Empty for single-color text; per segment, everything its build
        // reads (CoreTextEngine::Draw, the segments overload, #1337).
        std::vector<uint32_t> segmentColorHashes;

        bool operator==(const TextureCacheKey& other) const {
            return text == other.text &&
                   fontFamily == other.fontFamily &&
                   fontSize == other.fontSize &&
                   weight == other.weight &&
                   fontStyle == other.fontStyle &&
                   maxWidth == other.maxWidth &&
                   numberOfLines == other.numberOfLines &&
                   overflow == other.overflow &&
                   letterSpacing == other.letterSpacing &&
                   lineHeight == other.lineHeight &&
                   textDecoration == other.textDecoration &&
                   colorHash == other.colorHash &&
                   textAlign == other.textAlign &&
                   capTrim == other.capTrim &&
                   segmentColorHashes == other.segmentColorHashes;
        }
    };

    struct TextureCacheKeyHash {
        std::size_t operator()(const TextureCacheKey& key) const {
            std::size_t h = std::hash<std::string>()(key.text);
            h ^= std::hash<std::string>()(key.fontFamily) << 1;
            h ^= std::hash<float>()(key.fontSize) << 2;
            h ^= std::hash<int>()(static_cast<int>(key.weight)) << 3;
            h ^= std::hash<float>()(key.maxWidth) << 4;
            h ^= std::hash<int>()(key.numberOfLines) << 5;
            h ^= std::hash<int>()(static_cast<int>(key.overflow)) << 6;
            h ^= std::hash<int>()(static_cast<int>(key.fontStyle)) << 7;
            h ^= std::hash<float>()(key.letterSpacing) << 8;
            h ^= std::hash<float>()(key.lineHeight) << 9;
            h ^= std::hash<int>()(key.textDecoration) << 10;
            h ^= std::hash<uint32_t>()(key.colorHash) << 11;
            h ^= std::hash<int>()(static_cast<int>(key.textAlign)) << 12;
            h ^= std::hash<bool>()(key.capTrim) << 13;
            for (size_t i = 0; i < key.segmentColorHashes.size(); i++) {
                h ^= std::hash<uint32_t>()(key.segmentColorHashes[i]) << (11 + i % 4);
            }
            return h;
        }
    };

    struct CachedTexture {
        void* texture;      // id<MTLTexture>
        float displayWidth;
        float displayHeight;
        float paddingPts;
        // Half-leading offset added to drawY at use time so single-line
        // glyphs end up centred inside the inflated lineHeight slot when
        // paragraph minLineHeight is set. Mirrors CSS's half-leading rule
        // and matches what the framesetter does naturally per-line; without
        // it the single-line CTLine path renders ~leading/2 higher than
        // framesetter for the same origin. Zero when paragraph style is
        // absent or already matches the natural metric.
        float halfLeadingY;
        size_t bytes = 0;    // what the device holds for it (StoreTexture)
        uint64_t frame = 0;  // the last frame that drew it
    };

    std::list<std::pair<TextureCacheKey, CachedTexture>> _lruList;  // front = most recently used
    std::unordered_map<TextureCacheKey, std::list<std::pair<TextureCacheKey, CachedTexture>>::iterator, TextureCacheKeyHash> _lruMap;
    static constexpr size_t MAX_TEXTURE_CACHE_SIZE = 512;  // Increased from 256
    // Two 2560 x 1600 windows of text. A paragraph that changes as someone
    // speaks makes a texture per change, so a count alone let the cache grow
    // to 512 of whatever size (CoreTextTextures.mm).
    static constexpr size_t MAX_TEXTURE_CACHE_BYTES = 32u << 20;
    size_t _textureBytes = 0;
    uint64_t _texturesDrawn = 0;  // rasterized and stored, ever
    uint64_t _frame = 0;
    // The entry for a key, moved to the front and marked as drawn this frame;
    // nullptr when the text has to be rasterized.
    const CachedTexture* FindTexture(const TextureCacheKey& key);
    // Takes over the texture's reference.
    void StoreTexture(const TextureCacheKey& key, CachedTexture cached);
    void DropOldestTexture();
    void ClearTextures();

    // Metric cache — separate from the texture cache because Measure is called
    // many times per element per frame (capTrim, metrics, substring measures
    // for selection offsets, Yoga measure callback) and building an attributed
    // string + CTLine every call dominates text-heavy scenes. Keyed on the
    // fields that affect width/height only.
    struct MeasureCacheKey {
        std::string text;
        std::string fontFamily;
        float fontSize;
        FontWeight weight;
        FontStyle fontStyle;
        float maxWidth;     // 0 = unconstrained
        float letterSpacing;
        float lineHeight;
        bool capTrim;

        bool operator==(const MeasureCacheKey& other) const {
            return text == other.text &&
                   fontFamily == other.fontFamily &&
                   fontSize == other.fontSize &&
                   weight == other.weight &&
                   fontStyle == other.fontStyle &&
                   maxWidth == other.maxWidth &&
                   letterSpacing == other.letterSpacing &&
                   lineHeight == other.lineHeight &&
                   capTrim == other.capTrim;
        }
    };

    struct MeasureCacheKeyHash {
        std::size_t operator()(const MeasureCacheKey& key) const {
            std::size_t h = std::hash<std::string>()(key.text);
            h ^= std::hash<std::string>()(key.fontFamily) << 1;
            h ^= std::hash<float>()(key.fontSize) << 2;
            h ^= std::hash<int>()(static_cast<int>(key.weight)) << 3;
            h ^= std::hash<int>()(static_cast<int>(key.fontStyle)) << 4;
            h ^= std::hash<float>()(key.maxWidth) << 5;
            h ^= std::hash<float>()(key.letterSpacing) << 6;
            h ^= std::hash<float>()(key.lineHeight) << 7;
            h ^= std::hash<bool>()(key.capTrim) << 8;
            return h;
        }
    };

    std::list<std::pair<MeasureCacheKey, TextMetrics>> _measureLruList;
    std::unordered_map<MeasureCacheKey, std::list<std::pair<MeasureCacheKey, TextMetrics>>::iterator, MeasureCacheKeyHash> _measureLruMap;
    static constexpr size_t MAX_MEASURE_CACHE_SIZE = 1024;

    // Inflated-line-ascent cache. CoreText's framesetter splits paragraph
    // minLineHeight inflation between ascent and descent slightly
    // asymmetrically (font-dependent), so the half-leading offset that
    // aligns the single-line CTLine path with the framesetter's first
    // line is `inflatedLineAscent - naturalAscent` — NOT `(lineHeight -
    // natural)/2`. We compute the exact value once per (font, size,
    // weight, fontStyle, lineHeight) tuple by running a short framesetter
    // probe and keep it in this map. Skipped when paragraph style is
    // absent (lineHeight == 0) or no inflation applies.
    struct InflatedAscentKey {
        std::string fontFamily;
        float fontSize;
        FontWeight weight;
        FontStyle fontStyle;
        float lineHeight;

        bool operator==(const InflatedAscentKey& other) const {
            return fontFamily == other.fontFamily &&
                   fontSize == other.fontSize &&
                   weight == other.weight &&
                   fontStyle == other.fontStyle &&
                   lineHeight == other.lineHeight;
        }
    };
    struct InflatedAscentKeyHash {
        std::size_t operator()(const InflatedAscentKey& k) const {
            std::size_t h = std::hash<std::string>()(k.fontFamily);
            h ^= std::hash<float>()(k.fontSize) << 1;
            h ^= std::hash<int>()(static_cast<int>(k.weight)) << 2;
            h ^= std::hash<int>()(static_cast<int>(k.fontStyle)) << 3;
            h ^= std::hash<float>()(k.lineHeight) << 4;
            return h;
        }
    };
    std::unordered_map<InflatedAscentKey, float, InflatedAscentKeyHash> _inflatedAscentCache;

    // Per-font wrap leading (framesetter advance minus ascent+descent), keyed
    // by the cached CTFontRef pointer (stable while _fontCache holds the
    // font). Cleared alongside _fontCache. See GetWrapLeading.
    std::unordered_map<void*, float> _wrapLeadingCache;

    /**
     * Extra per-line advance the framesetter adds beyond ascent+descent in
     * natural (no explicit lineHeight) wrap layout. NOT CTFontGetLeading —
     * that reports 0 for SF Pro while the framesetter actually advances lines
     * by ~fontSize * 1.24 (16.17 at fs13 vs ascent+descent 13.0). Derived
     * empirically from a cached two-line probe frame so the value matches
     * what layout actually does. Feeds FontMetrics.leading.
     */
    float GetWrapLeading(void* font);

    /**
     * Engine-internal: the framesetter's chosen ascent inflation
     * (`inflatedLineAscent - naturalLineAscent`) for the given style. Used
     * by the textBoxTrim:"cap" path so single-line and wrap stay consistent;
     * by the wrap-path shift to convert framesetter geometry to CSS
     * half-leading. Cached per style.
     */
    float GetFramesetterAscentInflation(const TextStyle& style);

    /**
     * Returns the draw-time Y offset to apply at the single-line / non-wrap
     * draw site so the baseline lands at the cap-centered target (computed
     * from the PRIMARY font's cap geometry; see the .mm for the per-mode
     * targets). `lineAscent` is the ascent of the CTLine being drawn
     * (CTLineGetTypographicBounds), which is where CoreText puts the
     * baseline: a fallback run (⌘, CJK, emoji) makes it taller than the
     * font's own ascent, and subtracting the font's instead dropped the
     * whole run by the difference.
     */
    float GetHalfLeadingOffset(const TextStyle& style, float lineAscent);

    /**
     * Returns the draw-time Y offset for the wrap-path texture. The texture
     * itself bakes in framesetter per-line origins (asymmetric inflation);
     * shifting the whole texture by `(CSS - CT)` at draw time lands glyphs
     * at CSS half-leading positions. Zero for capTrim:true (the framesetter
     * geometry already places the cap-line where we want it for cap-trim
     * mode).
     */
    float GetWrapHalfLeadingOffset(const TextStyle& style, float natural);

    float _fontScaleFactor = 1.0f;
    float _contentScale = 1.0f;  // Zoom-aware raster scale multiplier

    // Cached system font family list. Enumeration via CTFontManager is slow
    // and the list is effectively static, so we build it lazily once.
    std::vector<std::string> _systemFontFamilies;
    bool _systemFontsCached = false;

    std::unique_ptr<GlyphAtlas> _glyphAtlas;

    // Scratch buffers reused by DrawViaGlyphAtlas across all runs in all
    // text draws. Heap storage persists between calls; clear() only resets
    // size, so no allocation in the steady state.
    mutable std::vector<CGGlyph> _glyphScratch;
    mutable std::vector<CGPoint> _glyphPositionScratch;

    // Shaped single-line atlas text (#1116): the glyphs, run fonts and pen
    // positions one CTLine produced, kept so a frame that draws the same text
    // again emits its atlas quads without building an attributed string and
    // shaping it (about 80% of a Text draw before). Key: TextureCacheKey with
    // colorHash 0 (the atlas path bakes white and tints per quad; only
    // alpha >= 0.99 reaches it). Layout is in points, so a content-scale
    // change keeps entries; a font-scale change clears them (the fonts change).
    struct AtlasLineRun {
        void* font;         // CTFontRef, RETAINED by the entry
        uint32_t first;     // into AtlasLine::glyphs / positions
        uint32_t count;
    };
    struct AtlasLine {
        std::vector<AtlasLineRun> runs;
        std::vector<CGGlyph> glyphs;
        std::vector<CGPoint> positions;
        CGFloat ascent = 0;     // CTLineGetTypographicBounds of the line
        double lineWidth = 0;
        size_t bytes = 0;       // what the entry counts against the budget
    };
    using AtlasLineList = std::list<std::pair<TextureCacheKey, AtlasLine>>;
    AtlasLineList _atlasLineList;  // front = most recently used
    std::unordered_map<TextureCacheKey, AtlasLineList::iterator, TextureCacheKeyHash> _atlasLineMap;
    size_t _atlasLineBytes = 0;
    uint64_t _atlasLineHits = 0, _atlasLineShaped = 0;
    // About 11k typical labels (12 glyphs); a 308-node board draws ~2800.
    static constexpr size_t MAX_ATLAS_LINE_CACHE_BYTES = 4u << 20;
    // False when a run is a color-glyph (emoji) font: the caller draws the
    // line by the full-texture path, as DrawViaGlyphAtlas does.
    static bool BuildAtlasLine(void* ctLineRaw, AtlasLine& out);
    void EmitAtlasLine(IRenderer& renderer, const AtlasLine& line, const Point& origin,
                       const Color& color);
    void EmitGlyphs(MetalRenderer& renderer, const CGGlyph* glyphs, const CGPoint* positions,
                    size_t count, void* font, float originX, float baselineY, const Color& color);
    void StoreAtlasLine(const TextureCacheKey& key, AtlasLine&& line);
    void ClearAtlasLineCache();
    static void ReleaseAtlasLine(AtlasLine& line);

    // Render text via glyph atlas (individual glyph quads from shared atlas texture)
    // Returns true if successful, false if fallback to full-string path is needed
    // honorRunColors: read each run's kCTForegroundColorAttributeName and tint
    // that run's glyph quads with it (the segmented path bakes real colors
    // into the attributed string). false = tint everything with `color`
    // (plain path; its attributed string bakes white). #489: this is what
    // lets segmented/pill text share the atlas raster with plain text.
    bool DrawViaGlyphAtlas(IRenderer& renderer, void* ctLineRaw,
                           const Point& origin, const Color& color,
                           bool honorRunColors = false);

public:
    CoreTextEngine(void* device);
    ~CoreTextEngine() override;

    TextMetrics Measure(const std::string& text, const TextStyle& style, float maxWidth) override;
    FontMetrics GetFontMetrics(const TextStyle& style) override;
    /**
     * Returns the half-leading offset (`inflatedLineAscent -
     * naturalLineAscent`) the framesetter applies for the given style.
     * Zero when paragraph style is absent or doesn't inflate the line.
     * Caches the per-style result; on first lookup runs a single-line
     * framesetter probe to read the actual inflated lineAscent.
     */
    float GetSingleLineHalfLeadingOffset(const TextStyle& style) override;
    void Draw(IRenderer& renderer, const std::string& text, const TextStyle& style, const Point& origin, float maxWidth) override;
    void Draw(IRenderer& renderer, const std::string& text, const TextStyle& style,
              const std::vector<TextSegment>& segments, const Point& origin, float maxWidth) override;
    float GetDefaultFontSize() override;
    float GetFontScaleFactor() override;
    void RefreshFontScale() override;
    bool RegisterFont(const std::string& filePath) override;
    std::vector<std::string> GetAvailableSystemFonts() override;

    TextHitResult HitTest(const std::string& text, const TextStyle& style,
                          float maxWidth, float x, float y) override;
    float GetOffsetForIndex(const std::string& text, const TextStyle& style,
                            float maxWidth, size_t charIndex) override;
    std::vector<LineInfo> GetLineInfo(const std::string& text, const TextStyle& style,
                                      float maxWidth) override;

    void SetContentScale(float scale) override;
    float GetContentScale() const override;

    RenderedTextTexture RenderToTexture(const std::string& text, const TextStyle& style,
                                        float maxWidth, int padding) override;

    bool GetGlyphAtlasStats(GlyphAtlasStats& out) override;
    bool GetTextLineCacheStats(TextLineCacheStats& out) override;
    bool GetTextTextureCacheStats(TextLineCacheStats& out) override;
    void BeginFrame() override;
    void DebugClearTextLineCache() override { ClearAtlasLineCache(); }
    bool DebugConfigureGlyphAtlas(int pageSize, int maxPages) override;

    void DrawMonospaceCells(IRenderer& renderer, const std::string& text,
                            const uint16_t* clusterByteLens,
                            const uint8_t* clusterCellWidths,
                            size_t clusterCount, const TextStyle& style,
                            const Point& origin, float cellWidth) override;

    void* GetFont(const TextStyle& style);
    static float FontWeightToCT(FontWeight weight);
};

} // namespace magerie
