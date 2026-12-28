// CoreTextEngine's glyph-atlas lines: a CTLine's glyphs drawn as quads from
// the shared atlas (DrawViaGlyphAtlas), and the shaped-line cache that lets a
// frame redraw a line without shaping it again (#1116).

#import "platform/apple/shared/CoreTextEngine.h"
#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/GlyphAtlas.h"
#import <CoreText/CoreText.h>
#import <CoreGraphics/CoreGraphics.h>
#include <algorithm>
#include <cmath>
#include <vector>

namespace magerie {

bool CoreTextEngine::BuildAtlasLine(void* ctLineRaw, AtlasLine& out) {
    CTLineRef line = (CTLineRef)ctLineRaw;
    CFArrayRef runs = CTLineGetGlyphRuns(line);
    CFIndex runCount = CFArrayGetCount(runs);
    // Color glyphs can't be tinted: the caller uses the full-string path
    // (DrawViaGlyphAtlas's pre-scan, #561 M1).
    for (CFIndex r = 0; r < runCount; r++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, r);
        CTFontRef runFont = (CTFontRef)CFDictionaryGetValue(CTRunGetAttributes(run), kCTFontAttributeName);
        if (runFont && (CTFontGetSymbolicTraits(runFont) & kCTFontTraitColorGlyphs)) return false;
    }
    CGFloat descent = 0, leading = 0;
    out.lineWidth = CTLineGetTypographicBounds(line, &out.ascent, &descent, &leading);
    out.runs.reserve(runCount);
    for (CFIndex r = 0; r < runCount; r++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, r);
        CFIndex glyphCount = CTRunGetGlyphCount(run);
        if (glyphCount == 0) continue;
        CTFontRef runFont = (CTFontRef)CFDictionaryGetValue(CTRunGetAttributes(run), kCTFontAttributeName);
        AtlasLineRun lr;
        lr.font = runFont ? (void*)CFRetain(runFont) : nullptr;
        lr.first = static_cast<uint32_t>(out.glyphs.size());
        lr.count = static_cast<uint32_t>(glyphCount);
        out.glyphs.resize(out.glyphs.size() + glyphCount);
        out.positions.resize(out.positions.size() + glyphCount);
        CTRunGetGlyphs(run, CFRangeMake(0, 0), out.glyphs.data() + lr.first);
        CTRunGetPositions(run, CFRangeMake(0, 0), out.positions.data() + lr.first);
        out.runs.push_back(lr);
    }
    out.bytes = sizeof(AtlasLine) + out.runs.size() * sizeof(AtlasLineRun) +
                out.glyphs.size() * (sizeof(CGGlyph) + sizeof(CGPoint));
    return true;
}

// One run's glyphs as atlas quads.
//
// Bearings from the atlas are snapped to the raster pixel grid (see
// RasterizeGlyph), so all glyphs on one baseline share the same fractional
// pixel offset and bilinear filtering treats them alike: no per-quad snapping.
//
// Large text (#1508): the raster scale follows the board's zoom only once it
// settles, so during a zoom-out a headline's letters are many times the size
// they show at, one to an atlas page. They take a bitmap halved until it has
// two to four pixels a shown one, and letters outside the drawn area take none.
void CoreTextEngine::EmitGlyphs(MetalRenderer& renderer, const CGGlyph* glyphs, const CGPoint* positions,
                                size_t count, void* font, float originX, float baselineY, const Color& color) {
    constexpr float LARGE_EM_PIXELS = 256.0f;
    constexpr int MAX_HALVINGS = 8;
    float pageW = (float)_glyphAtlas->GetPageWidth();
    float pageH = (float)_glyphAtlas->GetPageHeight();
    const float raster = _glyphAtlas->GetRasterScale();
    const bool large = font && (float)CTFontGetSize((CTFontRef)font) * raster >= LARGE_EM_PIXELS;
    int halvings = 0;
    if (large) {
        const float shown = std::max(renderer.PixelsPerPoint(), 0.001f);
        halvings = std::clamp((int)std::floor(std::log2(raster / (2.0f * shown))), 0, MAX_HALVINGS);
    }
    for (size_t i = 0; i < count; i++) {
        CGGlyph glyphID = glyphs[i];
        if (glyphID == 0) continue;  // Skip .notdef glyph
        float penX = originX + (float)positions[i].x;
        float penY = baselineY + (float)positions[i].y;
        if (large) {
            CGRect box;
            CTFontGetBoundingRectsForGlyphs((CTFontRef)font, kCTFontOrientationDefault, &glyphID, &box, 1);
            const float pad = 4.0f * std::ldexp(1.0f, halvings) / raster;  // the bitmap's margin
            Rect area(penX + (float)box.origin.x - pad, penY - (float)(box.origin.y + box.size.height) - pad,
                      (float)box.size.width + 2.0f * pad, (float)box.size.height + 2.0f * pad);
            if (renderer.IsRectOutsideDrawArea(area)) continue;
        }
        const PackedGlyph* packed = _glyphAtlas->GetGlyph(glyphID, font, halvings);
        if (!packed || packed->atlasW == 0) continue;
        Rect screenRect(penX + packed->bearingX, penY + packed->bearingY,
                        (float)packed->atlasW / packed->pixelsPerPoint, (float)packed->atlasH / packed->pixelsPerPoint);
        float u0 = (float)packed->atlasX / pageW;
        float v0 = (float)packed->atlasY / pageH;
        float u1 = (float)(packed->atlasX + packed->atlasW) / pageW;
        float v1 = (float)(packed->atlasY + packed->atlasH) / pageH;
        renderer.AddTexturedQuadUV(screenRect, u0, v0, u1, v1,
                                   _glyphAtlas->GetPageTexture(packed->pageIndex), color, false);
    }
}

// The quads DrawViaGlyphAtlas emits for the line BuildAtlasLine read, through
// the same EmitGlyphs, so a cached draw lands on the same pixels.
void CoreTextEngine::EmitAtlasLine(IRenderer& renderer, const AtlasLine& line, const Point& origin,
                                   const Color& color) {
    MetalRenderer* metalRenderer = static_cast<MetalRenderer*>(&renderer);
    float baselineWorldY = origin.y + (float)line.ascent;
    float snappedBaselineY = _contentScale > 0.0f
        ? std::round(baselineWorldY * _contentScale) / _contentScale
        : baselineWorldY;
    for (const AtlasLineRun& run : line.runs) {
        EmitGlyphs(*metalRenderer, line.glyphs.data() + run.first, line.positions.data() + run.first,
                   run.count, run.font, origin.x, snappedBaselineY, color);
    }
}

void CoreTextEngine::StoreAtlasLine(const TextureCacheKey& key, AtlasLine&& line) {
    _atlasLineShaped++;
    line.bytes += key.text.size() + key.fontFamily.size();
    if (line.bytes > MAX_ATLAS_LINE_CACHE_BYTES / 64) {  // one huge line never flushes the rest
        ReleaseAtlasLine(line);
        return;
    }
    auto existing = _atlasLineMap.find(key);
    if (existing != _atlasLineMap.end()) {
        _atlasLineBytes -= existing->second->second.bytes;
        ReleaseAtlasLine(existing->second->second);
        _atlasLineList.erase(existing->second);
        _atlasLineMap.erase(existing);
    }
    _atlasLineBytes += line.bytes;
    _atlasLineList.emplace_front(key, std::move(line));
    _atlasLineMap[key] = _atlasLineList.begin();
    while (_atlasLineBytes > MAX_ATLAS_LINE_CACHE_BYTES && !_atlasLineList.empty()) {
        auto& oldest = _atlasLineList.back();
        _atlasLineBytes -= oldest.second.bytes;
        ReleaseAtlasLine(oldest.second);
        _atlasLineMap.erase(oldest.first);
        _atlasLineList.pop_back();
    }
}

void CoreTextEngine::ReleaseAtlasLine(AtlasLine& line) {
    for (AtlasLineRun& run : line.runs) {
        if (run.font) CFRelease((CTFontRef)run.font);
        run.font = nullptr;
    }
}

void CoreTextEngine::ClearAtlasLineCache() {
    for (auto& entry : _atlasLineList) ReleaseAtlasLine(entry.second);
    _atlasLineList.clear();
    _atlasLineMap.clear();
    _atlasLineBytes = 0;
}

bool CoreTextEngine::GetTextLineCacheStats(TextLineCacheStats& out) {
    out.hits = _atlasLineHits;
    out.shaped = _atlasLineShaped;
    out.entries = _atlasLineList.size();
    out.bytes = _atlasLineBytes;
    out.budgetBytes = MAX_ATLAS_LINE_CACHE_BYTES;
    return true;
}

bool CoreTextEngine::DrawViaGlyphAtlas(IRenderer& renderer, void* ctLineRaw,
                                        const Point& origin, const Color& color,
                                        bool honorRunColors) {
    CTLineRef line = (CTLineRef)ctLineRaw;
    CFArrayRef runs = CTLineGetGlyphRuns(line);
    CFIndex runCount = CFArrayGetCount(runs);

    MetalRenderer* metalRenderer = dynamic_cast<MetalRenderer*>(&renderer);
    if (!metalRenderer) return false;

    // Pre-scan every run for color-glyph (emoji) fonts BEFORE emitting any
    // quads: a bail inside the emission loop would push a mixed line's runs
    // before the emoji, then the caller draws the SAME string by the
    // full-texture path, so the Latin glyphs' AA edges composite twice (0.5
    // over 0.5 -> 0.75) and read bolder (#561 M1).
    for (CFIndex r = 0; r < runCount; r++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, r);
        CFDictionaryRef attrs = CTRunGetAttributes(run);
        CTFontRef runFont = (CTFontRef)CFDictionaryGetValue(attrs, kCTFontAttributeName);
        if (runFont && (CTFontGetSymbolicTraits(runFont) & kCTFontTraitColorGlyphs)) {
            // Color glyphs can't be tinted - caller uses the full-string path
            return false;
        }
    }

    // Get typographic bounds for baseline calculation
    CGFloat ascent, descent, leading;
    CTLineGetTypographicBounds(line, &ascent, &descent, &leading);

    // Snap the baseline to the device-pixel grid. Flex centering of
    // pixel-grid-rounded rects leaves each text with a position-dependent
    // sub-pixel phase (up to half a grid step); two texts on one row can
    // otherwise land one device row apart. Snapping makes near-equal
    // unrounded baselines coincide exactly, and pairs with the grid-
    // quantized Yoga measure heights (TextElement::MeasureText) that make
    // the unrounded baselines near-equal in the first place (ui-audit TB5).
    float baselineWorldY = origin.y + (float)ascent;
    float snappedBaselineY = _contentScale > 0.0f
        ? std::round(baselineWorldY * _contentScale) / _contentScale
        : baselineWorldY;

    for (CFIndex r = 0; r < runCount; r++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, r);
        CFIndex glyphCount = CTRunGetGlyphCount(run);
        if (glyphCount == 0) continue;

        // Get the font for this run (may differ from base font for fallback
        // glyphs). Color-glyph runs were rejected by the pre-scan above.
        CFDictionaryRef attrs = CTRunGetAttributes(run);
        CTFontRef runFont = (CTFontRef)CFDictionaryGetValue(attrs, kCTFontAttributeName);

        // Reuse instance-scoped scratch buffers so per-run allocation is
        // limited to the first time the buffer needs to grow. resize() keeps
        // the buffer's capacity; in steady state this is a no-op.
        _glyphScratch.resize(glyphCount);
        _glyphPositionScratch.resize(glyphCount);
        CGGlyph* glyphs = _glyphScratch.data();
        CGPoint* positions = _glyphPositionScratch.data();
        CTRunGetGlyphs(run, CFRangeMake(0, 0), glyphs);
        CTRunGetPositions(run, CFRangeMake(0, 0), positions);

        // Plain path: the attributed string bakes white and the passed color
        // tints every run. Segmented path (honorRunColors, #489): the
        // attributed string carries the REAL per-segment colors — read the
        // run's foreground color and tint this run's glyph quads with it, so
        // pills / per-range colors share the atlas raster with plain text.
        Color runColor = color;
        if (honorRunColors) {
            CGColorRef fg = (CGColorRef)CFDictionaryGetValue(attrs, kCTForegroundColorAttributeName);
            if (fg) {
                size_t n = CGColorGetNumberOfComponents(fg);
                const CGFloat* comps = CGColorGetComponents(fg);
                if (comps && n >= 4) {
                    runColor = Color((float)comps[0], (float)comps[1], (float)comps[2], (float)comps[3]);
                } else if (comps && n == 2) {
                    runColor = Color((float)comps[0], (float)comps[0], (float)comps[0], (float)comps[1]);
                }
            }
        }

        EmitGlyphs(*metalRenderer, glyphs, positions, (size_t)glyphCount, (void*)runFont,
                   origin.x, snappedBaselineY, runColor);
    }

    return true;
}

} // namespace magerie
