#import "platform/apple/shared/GlyphAtlas.h"
#import <Metal/Metal.h>
#import <CoreText/CoreText.h>
#import <CoreGraphics/CoreGraphics.h>
#include <cmath>

namespace magerie {

GlyphAtlas::GlyphAtlas(void* device, float rasterScale)
    : _device(device), _rasterScale(rasterScale) {
}

GlyphAtlas::~GlyphAtlas() {
    Clear();
}

void GlyphAtlas::ReleaseRetired() {
    for (void* texture : _retired) CFRelease(texture);
    _retired.clear();
}

void GlyphAtlas::Clear() {
    ReleaseRetired();
    for (auto& page : _pages) {
        if (page.texture) {
            CFRelease(page.texture);
            page.texture = nullptr;
        }
    }
    _pages.clear();
    // Release the per-entry font retains taken in GetGlyph (#561 M3).
    for (auto& pair : _glyphMap) {
        if (pair.first.fontPtr) CFRelease((CTFontRef)pair.first.fontPtr);
    }
    _glyphMap.clear();
    _packPage = 0;
    _useCounter = 0;
    _evictionCount = 0;
}

void GlyphAtlas::DebugConfigure(int pageSize, int maxPages) {
    Clear();
    if (pageSize > 0) _pageSize = pageSize;
    if (maxPages > 0) _maxPages = maxPages;
}

void* GlyphAtlas::NewPageTexture() const {
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;

    MTLTextureDescriptor* desc = [MTLTextureDescriptor
        texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
        width:_pageSize height:_pageSize mipmapped:NO];
    desc.usage = MTLTextureUsageShaderRead;

    return (__bridge_retained void*)[device newTextureWithDescriptor:desc];
}

void GlyphAtlas::CreatePage() {
    AtlasPage page;
    page.texture = NewPageTexture();
    page.width = _pageSize;
    page.height = _pageSize;
    page.shelfY = 0;
    page.shelfHeight = 0;
    page.cursorX = 0;
    page.lastUse = ++_useCounter;

    _pages.push_back(page);
}

bool GlyphAtlas::TryPackInPage(size_t pageIdx, int pixelW, int pixelH,
                               uint16_t& outX, uint16_t& outY, uint8_t& outPage) {
    AtlasPage& page = _pages[pageIdx];

    // Fits in current shelf?
    if (page.cursorX + pixelW <= _pageSize && pixelH <= page.shelfHeight) {
        outX = static_cast<uint16_t>(page.cursorX);
        outY = static_cast<uint16_t>(page.shelfY);
        outPage = static_cast<uint8_t>(pageIdx);
        page.cursorX += pixelW;
        return true;
    }

    // Fresh (unused) shelf?
    if (page.cursorX == 0 && page.shelfY + pixelH <= _pageSize) {
        page.shelfHeight = pixelH;
        outX = 0;
        outY = static_cast<uint16_t>(page.shelfY);
        outPage = static_cast<uint8_t>(pageIdx);
        page.cursorX = pixelW;
        return true;
    }

    // Start new shelf below the current one
    int newShelfY = page.shelfY + page.shelfHeight;
    if (newShelfY + pixelH <= _pageSize) {
        page.shelfY = newShelfY;
        page.shelfHeight = pixelH;
        page.cursorX = pixelW;
        outX = 0;
        outY = static_cast<uint16_t>(page.shelfY);
        outPage = static_cast<uint8_t>(pageIdx);
        return true;
    }

    return false;
}

void GlyphAtlas::EvictPage(size_t pageIdx) {
    auto it = _glyphMap.begin();
    while (it != _glyphMap.end()) {
        if (it->second.pageIndex == pageIdx) {
            if (it->first.fontPtr) CFRelease((CTFontRef)it->first.fontPtr);  // #561 M3
            it = _glyphMap.erase(it);
        } else {
            ++it;
        }
    }
    AtlasPage& page = _pages[pageIdx];
    if (page.texture) _retired.push_back(page.texture);
    page.texture = NewPageTexture();
    page.shelfY = 0;
    page.shelfHeight = 0;
    page.cursorX = 0;
    page.lastUse = ++_useCounter;
    _evictionCount++;
}

bool GlyphAtlas::PackRect(int pixelW, int pixelH, uint16_t& outX, uint16_t& outY, uint8_t& outPage) {
    if (pixelW > _pageSize || pixelH > _pageSize) return false;  // glyph larger than a page

    if (_pages.empty()) {
        CreatePage();
        _packPage = 0;
    }

    // Current pack page first (the common case), then any other page with room
    // (a page evicted earlier keeps accepting glyphs until it's full again).
    if (TryPackInPage(_packPage, pixelW, pixelH, outX, outY, outPage)) return true;
    for (size_t i = 0; i < _pages.size(); i++) {
        if (i == _packPage) continue;
        if (TryPackInPage(i, pixelW, pixelH, outX, outY, outPage)) {
            _packPage = i;
            return true;
        }
    }

    // All pages full: grow up to the cap
    if (_pages.size() < (size_t)_maxPages) {
        CreatePage();
        _packPage = _pages.size() - 1;
        return TryPackInPage(_packPage, pixelW, pixelH, outX, outY, outPage);
    }

    // Evict the least-recently-used page and pack there. The old code always
    // wiped page 0 AND kept packing into _pages.back(), so once every page
    // filled, each new glyph re-wiped page 0 for itself: a one-live-glyph
    // steady state with a rasterize per glyph per frame (#561 M2).
    size_t victim = 0;
    uint64_t oldest = UINT64_MAX;
    for (size_t i = 0; i < _pages.size(); i++) {
        if (_pages[i].lastUse < oldest) {
            oldest = _pages[i].lastUse;
            victim = i;
        }
    }
    EvictPage(victim);
    _packPage = victim;
    return TryPackInPage(_packPage, pixelW, pixelH, outX, outY, outPage);
}

PackedGlyph GlyphAtlas::RasterizeGlyph(uint16_t glyphID, void* font, int halvings) {
    CTFontRef ctFont = (CTFontRef)font;
    CGGlyph glyph = (CGGlyph)glyphID;

    // Get glyph metrics
    CGRect bbox;
    CTFontGetBoundingRectsForGlyphs(ctFont, kCTFontOrientationDefault, &glyph, &bbox, 1);

    // Skip empty glyphs (spaces etc.)
    if (bbox.size.width < 0.01 && bbox.size.height < 0.01) {
        return PackedGlyph{};
    }

    // Pixel dimensions with padding, at the scale asked for or, for a glyph
    // that would not fit a page, the largest halving of it that does.
    float rasterScale = std::ldexp(_rasterScale, -halvings);
    int pixelW = 0, pixelH = 0;
    for (;; rasterScale *= 0.5f) {
        pixelW = (int)ceil(bbox.size.width * rasterScale) + GLYPH_PADDING * 2;
        pixelH = (int)ceil(bbox.size.height * rasterScale) + GLYPH_PADDING * 2;
        if ((pixelW <= _pageSize && pixelH <= _pageSize) || rasterScale < 0.01f) break;
    }
    if (pixelW < 1) pixelW = 1;
    if (pixelH < 1) pixelH = 1;

    // Create bitmap context (CG coords: Y-up, origin bottom-left)
    // CGBitmapContextCreate with NULL data stores rows top-to-bottom in memory,
    // which matches Metal's texture layout (row 0 = top). So CG y=height maps
    // to memory[0] = Metal row 0 = texture top. No flip needed.
    CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
    size_t bytesPerRow = pixelW * 4;
    CGContextRef ctx = CGBitmapContextCreate(nullptr, pixelW, pixelH, 8, bytesPerRow,
        colorSpace, kCGBitmapByteOrderDefault | kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(colorSpace);

    if (!ctx) {
        return PackedGlyph{};
    }

    CGContextClearRect(ctx, CGRectMake(0, 0, pixelW, pixelH));
    CGContextScaleCTM(ctx, rasterScale, rasterScale);

    // Position glyph pen so that bounding box falls within the bitmap with padding.
    // CG coords: bbox bottom-left = pen + (bbox.origin.x, bbox.origin.y)
    // We want bbox bottom-left at (padPts, padPts) in CG points.
    // So pen = (padPts - bbox.origin.x, padPts - bbox.origin.y)
    //
    // Snap pen position to the raster pixel grid. This ensures that the bearing
    // offsets (pen-to-bitmap-edge distances) are exact integers in pixel space.
    // At draw time, bearingX/Y * scale contribute only whole-pixel offsets,
    // so ALL glyphs on the same baseline share the same fractional pixel position.
    // Without this, each glyph lands at a different subpixel offset, and bilinear
    // filtering shifts each character's visual baseline independently — causing
    // visible vertical "jumping" between adjacent letters.
    float padPts = (float)GLYPH_PADDING / rasterScale;
    float penX = roundf((padPts - (float)bbox.origin.x) * rasterScale) / rasterScale;
    float penY = roundf((padPts - (float)bbox.origin.y) * rasterScale) / rasterScale;

    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
    CGPoint position = CGPointMake(penX, penY);
    CTFontDrawGlyphs(ctFont, &glyph, &position, 1, ctx);

    // Get bitmap data and upload to atlas
    void* bitmapData = CGBitmapContextGetData(ctx);

    uint16_t atlasX, atlasY;
    uint8_t pageIdx;
    if (!PackRect(pixelW, pixelH, atlasX, atlasY, pageIdx)) {
        CGContextRelease(ctx);
        return PackedGlyph{};
    }

    id<MTLTexture> pageTex = (__bridge id<MTLTexture>)_pages[pageIdx].texture;
    MTLRegion region = MTLRegionMake2D(atlasX, atlasY, pixelW, pixelH);
    [pageTex replaceRegion:region mipmapLevel:0 withBytes:bitmapData bytesPerRow:bytesPerRow];

    CGContextRelease(ctx);

    // Compute bearings from the snapped pen position and actual bitmap dimensions.
    // Since penX/penY are pixel-aligned (pen * rasterScale is integer) and
    // pixelW/pixelH are integers, bearing * rasterScale is always an integer.
    // IMPORTANT: This formula requires penX/penY to be pixel-aligned (see roundf
    // above). Without pen snapping, use exact bbox metrics instead to avoid a
    // systematic upward shift from ceil() rounding in pixelH.
    //
    // bearingX = bitmap left edge - pen X = 0 - penX = -penX
    float bearingX = -penX;

    // bearingY = bitmap top edge - pen Y (in screen Y-down coords)
    //   In CG (Y-up): pen is at penY from bitmap bottom
    //   In screen (Y-down): pen is at (bitmapH - penY) from bitmap top
    //   bearingY = -(bitmapH - penY) = penY - bitmapH
    float bitmapHPts = (float)pixelH / rasterScale;
    float bearingY = penY - bitmapHPts;

    PackedGlyph result;
    result.atlasX = atlasX;
    result.atlasY = atlasY;
    result.atlasW = (uint16_t)pixelW;
    result.atlasH = (uint16_t)pixelH;
    result.bearingX = bearingX;
    result.bearingY = bearingY;
    result.pageIndex = pageIdx;
    result.pixelsPerPoint = rasterScale;
    return result;
}

const PackedGlyph* GlyphAtlas::GetGlyph(uint16_t glyphID, void* font, int halvings) {
    GlyphKey key{glyphID, (uintptr_t)font, static_cast<uint8_t>(halvings)};

    auto it = _glyphMap.find(key);
    if (it != _glyphMap.end()) {
        if (it->second.atlasW > 0 && it->second.pageIndex < _pages.size()) {
            _pages[it->second.pageIndex].lastUse = ++_useCounter;
        }
        return &it->second;
    }

    PackedGlyph packed = RasterizeGlyph(glyphID, font, halvings);
    // Retain the font for the lifetime of the entry (#561 M3): fallback-run
    // fonts die with their CTLine, and a recycled CTFontRef address would
    // alias this cached glyph to a different font. Released in EvictPage/Clear.
    if (font) CFRetain((CTFontRef)font);
    auto result = _glyphMap.emplace(key, packed);
    if (packed.atlasW > 0 && packed.pageIndex < _pages.size()) {
        _pages[packed.pageIndex].lastUse = ++_useCounter;
    }
    return &result.first->second;
}

void* GlyphAtlas::GetPageTexture(uint8_t pageIndex) const {
    if (pageIndex >= _pages.size()) return nullptr;
    return _pages[pageIndex].texture;
}

} // namespace magerie
