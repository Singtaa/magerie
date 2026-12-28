#pragma once

#include "Types.h"
#include "Style.h"
#include <cstdint>
#include <string>
#include <vector>

// Forward declaration
namespace magerie { struct TextSegment; }

namespace magerie {

enum class TextOverflowMode {
    Clip,
    Ellipsis
};

// Horizontal alignment of the text within its layout width. Only meaningful
// when the text has a width to align against (otherwise the box shrinks to
// the content and there is no slack). Left is the default and preserves the
// pre-alignment rendering exactly.
enum class TextAlign {
    Left = 0,
    Center,
    Right
};

struct TextStyle {
    std::string fontFamily = "SF Pro";
    float fontSize = 0.0f;  // 0 = use system default
    FontWeight weight = FontWeight::Regular;
    FontStyle fontStyle = FontStyle::Normal;
    Color color = Color::White();
    int numberOfLines = 0;  // 0 = unlimited
    TextOverflowMode overflow = TextOverflowMode::Clip;
    float letterSpacing = 0.0f;  // 0 = default kerning
    float lineHeight = 0.0f;  // 0 = auto (use font metrics)
    uint8_t textDecoration = 0;  // bitmask: 1 = underline, 2 = line-through
    bool capTrim = false;  // Trim bounding box top to cap height
    TextAlign textAlign = TextAlign::Left;  // Horizontal alignment within layout width
    // Monospace cell pitch, in points. 0 = off (every normal caller).
    //
    // Set by TerminalElement so a grid row's glyphs advance at EXACTLY the
    // cell width the element positions runs with. Engines that already
    // advance at the measured width ignore it: CoreText's Measure returns the
    // font's true fractional advance, so cell width and draw pitch are the
    // same number by construction. DirectWrite's Measure CEILS to whole
    // pixels (Consolas at 13pt: natural 7.2 -> reported 8), so without this
    // the drift compounds across a run - 24 columns landed ~2.4 cells left of
    // the grid (#561). DirectWriteEngine pins the pitch via
    // IDWriteTextLayout1::SetCharacterSpacing's minimumAdvanceWidth.
    float monospaceCellWidth = 0.0f;
};

struct TextMetrics {
    float width = 0.0f;
    float height = 0.0f;
    float capTrimOffset = 0.0f;  // Y offset to shift draw origin when capTrim is active
};

// Per-font typographic landmarks at a given size+weight+style. Lets JS
// position UI elements at cap-line, baseline, optical mid, or x-line
// without hardcoding font-specific constants. All values are positive
// distances from the baseline (or, for descent, below it).
struct FontMetrics {
    float ascent = 0.0f;     // Baseline to glyph extent top
    float descent = 0.0f;    // Baseline to glyph extent bottom (positive)
    float capHeight = 0.0f;  // Baseline to cap line (uppercase top)
    float xHeight = 0.0f;    // Baseline to x line (lowercase top)
    float leading = 0.0f;    // Extra per-line advance THIS ENGINE's wrap layout
                             // adds beyond ascent+descent. CoreText: the font's
                             // leading (framesetter advance = ascent+descent+
                             // leading, ~3.2px at fs13 SF Pro). DirectWrite: 0
                             // (UNIFORM spacing deliberately drops lineGap).
                             // Multi-line height math in JS must use
                             // ascent + descent + leading as the line stride.
};

struct TextHitResult {
    size_t charIndex = 0;
    bool isTrailing = false;
};

// Result of rasterizing a text layout into a standalone image texture (#419
// Text node). `texture` is a platform texture handle (id<MTLTexture> on Metal),
// +1 retained - the CALLER takes ownership (registers it in the TextureRegistry,
// which releases it). Null on empty text or failure.
struct RenderedTextTexture {
    void* texture = nullptr;
    int width = 0;    // pixel width
    int height = 0;   // pixel height
};

struct LineInfo {
    size_t startIndex = 0;   // Byte offset of line start
    size_t endIndex = 0;     // Byte offset of line end
    float originX = 0.0f;    // X offset of the line's left edge from the text
                             // box left. 0 for left-aligned text; positive for
                             // center/right alignment (the frame/layout positions
                             // each line inside maxWidth). Both engines fill it.
    float originY = 0.0f;    // Y offset from top of text block
    float height = 0.0f;     // Line height
};

class IRenderer;

// Platform text backend (CoreTextEngine, DirectWriteEngine). Main thread only:
// neither backend locks, and DirectWrite's RenderToTexture swaps the shared D2D
// target. Draw's glyph-cache textures stay engine-owned.
class ITextEngine {
public:
    virtual ~ITextEngine() = default;

    virtual TextMetrics Measure(const std::string& text, const TextStyle& style, float maxWidth) = 0;

    // Per-font typographic landmarks (ascent, descent, capHeight, xHeight)
    // at the given fontFamily / fontSize / weight / style. Cheap when the
    // font is already in the engine's font cache.
    virtual FontMetrics GetFontMetrics(const TextStyle& style) = 0;

    // Y offset applied at draw time for a single-line render of the given
    // style, in points. For textBoxTrim:"none" this is the CSS half-leading
    // `(lineHeight - natural)/2`. For textBoxTrim:"cap" it is the
    // engine's framesetter-probe offset so single-line cap-line agrees
    // with the wrap path. Zero when paragraph style is absent or doesn't
    // inflate. Lets callers (e.g. TextElement bg painting) place a rect
    // at the cap line or baseline without re-implementing engine internals.
    virtual float GetSingleLineHalfLeadingOffset(const TextStyle& style) = 0;

    virtual void Draw(IRenderer& renderer, const std::string& text, const TextStyle& style, const Point& origin, float maxWidth) = 0;
    virtual void Draw(IRenderer& renderer, const std::string& text, const TextStyle& style,
                      const std::vector<TextSegment>& segments, const Point& origin, float maxWidth) = 0;

    // Default font size (14pt scaled by OS accessibility factor)
    virtual float GetDefaultFontSize() = 0;

    // Raw font scale factor from OS accessibility settings (1.0 = default)
    virtual float GetFontScaleFactor() = 0;

    // Apply font scale to an explicit fontSize, and to the style's other
    // typographic lengths with it: an explicit lineHeight or letterSpacing
    // left unscaled overlaps the lines of grown text (#889). 0 (natural line
    // height, no extra spacing) stays 0.
    float ApplyFontScale(float fontSize) { return fontSize * GetFontScaleFactor(); }

    // The same for an element: `follows` is Element::FollowsOsTextScale(),
    // false for text under an osTextScaleExempt View (board text, #889),
    // which keeps its authored size.
    float ScaleFor(bool follows, float value) { return follows ? ApplyFontScale(value) : value; }
    float DefaultFontSizeFor(bool follows) {
        return follows ? GetDefaultFontSize() : GetDefaultFontSize() / GetFontScaleFactor();
    }

    // Re-query OS font scale and clear caches if changed
    virtual void RefreshFontScale() = 0;

    // Register a custom font file (TTF/OTF) for use via fontFamily
    virtual bool RegisterFont(const std::string& filePath) = 0;

    // Enumerate installed system font family names (sorted, de-duped).
    // The result should be cached after first call — enumeration is slow
    // and the list is large and effectively static for the process
    // lifetime. Backs magerie.getAvailableSystemFonts() for the font picker.
    virtual std::vector<std::string> GetAvailableSystemFonts() = 0;

    // Character-level hit testing (for text selection)

    // Get character index at point relative to text origin
    virtual TextHitResult HitTest(const std::string& text, const TextStyle& style,
                                  float maxWidth, float x, float y) = 0;

    // Get X offset for a character index (for positioning selection rects)
    virtual float GetOffsetForIndex(const std::string& text, const TextStyle& style,
                                    float maxWidth, size_t charIndex) = 0;

    // Get line layout info for multi-line selection rect computation
    virtual std::vector<LineInfo> GetLineInfo(const std::string& text, const TextStyle& style,
                                              float maxWidth) = 0;

    // Content scale for zoom-aware text rasterization.
    // Text is rasterized at backingScale * contentScale pixels. Default 1.0 (no zoom).
    // Setting this clears the texture cache so text re-rasterizes at the new resolution.
    virtual void SetContentScale(float scale) = 0;
    virtual float GetContentScale() const = 0;

    // Rasterize `text` in `style` into a STANDALONE RGBA image texture with a
    // transparent background and PREMULTIPLIED alpha (the image-pipeline
    // convention: generators store premultiplied; the Video Render bake
    // un-premultiplies on readback). Unlike Draw (which caches a white-glyph
    // texture and tints it at composite), this bakes style.color into the
    // pixels - it is an image source, not composited UI text. Wrapped to
    // `maxWidth` when > 0, aligned per style.textAlign, with `padding`
    // transparent pixels of margin per side. Backs magerie.gpu.renderTextToTexture
    // for the Text node. The returned texture is +1 retained; the CALLER
    // registers it in the TextureRegistry (which releases it).
    //
    // CoreText lays out with a framesetter, DirectWrite draws an offscreen
    // compute bitmap (8ba30b4e): the first baseline sits ~ascent below the top
    // on both, offset by `padding` (canvas2d fillText relies on that, #422 P2).
    virtual RenderedTextTexture RenderToTexture(const std::string& text, const TextStyle& style,
                                                float maxWidth, int padding) = 0;

    // Monospace cell-grid drawing (#561)
    // Draw `text` with every grapheme CLUSTER pinned to an exact grid
    // column: cluster i starts at origin.x + (sum of clusterCellWidths[0..i))
    // * cellWidth. This is the terminal's glyph-level entry point: a plain
    // Draw() advances glyphs at the font's NATURAL pitch, which drifts off
    // the grid whenever natural != cellWidth (Windows: Measure() ceils to
    // whole px; both platforms: fallback fonts for CJK/symbols advance at
    // their own widths - the mixed-width pin in terminal-p1 red-lined both).
    //
    // clusterByteLens[i] = UTF-8 byte length of cluster i inside `text`
    // (base codepoint + combining marks, i.e. exactly one vterm cell's
    // chars). clusterCellWidths[i] = grid cells the cluster occupies (1 or
    // 2). Both engines position clusters exactly (CoreText: glyph-atlas quads
    // at forced pen X).
    virtual void DrawMonospaceCells(IRenderer& renderer, const std::string& text,
                                    const uint16_t* clusterByteLens,
                                    const uint8_t* clusterCellWidths,
                                    size_t clusterCount,
                                    const TextStyle& style, const Point& origin,
                                    float cellWidth) = 0;

    // Debug/test introspection of the glyph atlas. CoreText has one;
    // DirectWrite has none and uses the defaults (false: the JS binding
    // surfaces `null`).
    struct GlyphAtlasStats {
        size_t glyphCount = 0;      // live entries in the glyph map
        size_t pageCount = 0;       // allocated atlas pages
        uint64_t evictionCount = 0; // page evictions since last Clear
    };
    virtual bool GetGlyphAtlasStats(GlyphAtlasStats& out) {
        (void)out; return false;
    }
    // Debug/test introspection of the shaped-line cache (#1116): a frame that
    // draws text it drew before should shape nothing. CoreText caches shaped
    // lines; DirectWrite caches built layouts (#1321). An engine without one
    // returns false (the JS binding surfaces `null`).
    struct TextLineCacheStats {
        uint64_t hits = 0;      // draws served from the cache
        uint64_t shaped = 0;    // draws that shaped a line and stored it
        size_t entries = 0;
        size_t bytes = 0;       // counted against the engine's budget
        size_t budgetBytes = 0;
    };
    virtual bool GetTextLineCacheStats(TextLineCacheStats& out) {
        (void)out; return false;
    }
    // The same numbers for the cache of rasterized text, which CoreText has
    // for what its atlas cannot draw (`hits` stays 0). DirectWrite has none.
    virtual bool GetTextTextureCacheStats(TextLineCacheStats& out) {
        (void)out; return false;
    }
    // A frame is about to draw its text: a cache may tell what is on screen
    // from what was.
    virtual void BeginFrame() {}
    // Test-only: empty the shaped-line cache (counters keep counting).
    virtual void DebugClearTextLineCache() {}
    // Test-only: rebuild the atlas with a small page size / page cap so
    // eviction is reachable in-suite (clears all cached glyphs). Never call
    // outside tests.
    virtual bool DebugConfigureGlyphAtlas(int pageSize, int maxPages) {
        (void)pageSize; (void)maxPages; return false;
    }
};

} // namespace magerie
