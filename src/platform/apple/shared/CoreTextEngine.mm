#import "platform/apple/shared/CoreTextEngine.h"
#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/GlyphAtlas.h"
#import "platform/apple/shared/AppleStrings.h"
#include "elements/TextElement.h"
#import <Metal/Metal.h>
#import <CoreText/CoreText.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#include <vector>
#include <cstdlib>
#include <cstring>
#include <algorithm>
#include <strings.h>

namespace magerie {

// Set env var MAGERIE_CORETEXT_DEBUG=1 before launching to stream the Y-math
// of every text draw. Prints one line per Draw() call with either the glyph
// atlas baseline (path A) or the texture-path baseline (path B), so you can
// compare them side by side when debugging the 1px drop on hover.
static bool s_debugLogDraw = [] {
    const char* v = std::getenv("MAGERIE_CORETEXT_DEBUG");
    return v && v[0] && v[0] != '0';
}();

// Build a CTParagraphStyle carrying line-height (min == max) and/or horizontal
// alignment. Returns nullptr when neither is set, so callers add no paragraph
// attribute at all — this preserves the exact pre-alignment behavior for
// default left-aligned text with no explicit lineHeight. The caller owns the
// returned ref and must CFRelease it after adding it to the attributes dict.
static CTParagraphStyleRef CreateParagraphStyle(float lineHeight, TextAlign align) {
    bool hasLineHeight = lineHeight > 0.0f;
    bool hasAlign = align != TextAlign::Left;
    if (!hasLineHeight && !hasAlign) return nullptr;

    CTParagraphStyleSetting settings[3];
    size_t n = 0;
    CGFloat minLineHeight = lineHeight;
    CGFloat maxLineHeight = lineHeight;
    if (hasLineHeight) {
        settings[n++] = {kCTParagraphStyleSpecifierMinimumLineHeight, sizeof(CGFloat), &minLineHeight};
        settings[n++] = {kCTParagraphStyleSpecifierMaximumLineHeight, sizeof(CGFloat), &maxLineHeight};
    }
    CTTextAlignment ctAlign = kCTTextAlignmentLeft;
    if (align == TextAlign::Center) ctAlign = kCTTextAlignmentCenter;
    else if (align == TextAlign::Right) ctAlign = kCTTextAlignmentRight;
    if (hasAlign) {
        settings[n++] = {kCTParagraphStyleSpecifierAlignment, sizeof(CTTextAlignment), &ctAlign};
    }
    return CTParagraphStyleCreate(settings, n);
}

CoreTextEngine::CoreTextEngine(void* device) : _device(device) {
    RefreshFontScale();
    _glyphAtlas = std::make_unique<GlyphAtlas>(_device, 2.0f * _contentScale);
}

CoreTextEngine::~CoreTextEngine() {
    ClearTextures();

    // Release cached fonts
    for (auto& pair : _fontCache) {
        if (pair.second) {
            CFRelease((CTFontRef)pair.second);
        }
    }
    _fontCache.clear();
    _wrapLeadingCache.clear();  // keyed by the released CTFontRef pointers
    ClearAtlasLineCache();
}

float CoreTextEngine::FontWeightToCT(FontWeight weight) {
    // Map our FontWeight enum to CoreText weight values
    // CoreText uses -1.0 (ultra light) to 1.0 (ultra heavy)
    switch (weight) {
        case FontWeight::Thin:       return -0.8f;
        case FontWeight::ExtraLight: return -0.6f;
        case FontWeight::Light:      return -0.4f;
        case FontWeight::Regular:    return 0.0f;
        case FontWeight::Medium:     return 0.23f;
        case FontWeight::SemiBold:   return 0.3f;
        case FontWeight::Bold:       return 0.4f;
        case FontWeight::ExtraBold:  return 0.56f;
        case FontWeight::Black:      return 0.62f;
    }
    return 0.0f;
}

void* CoreTextEngine::GetFont(const TextStyle& style) {
    FontKey key{style.fontFamily, style.fontSize, style.weight, style.fontStyle};

    auto it = _fontCache.find(key);
    if (it != _fontCache.end()) {
        return it->second;
    }

    // Build symbolic traits (italic)
    CTFontSymbolicTraits symbolicTraits = 0;
    if (style.fontStyle == FontStyle::Italic) {
        symbolicTraits |= kCTFontItalicTrait;
    }

    NSMutableDictionary* traits = [NSMutableDictionary dictionaryWithDictionary:@{
        (NSString*)kCTFontWeightTrait: @(FontWeightToCT(style.weight))
    }];
    if (symbolicTraits != 0) {
        traits[(NSString*)kCTFontSymbolicTrait] = @(symbolicTraits);
    }

    // Parse comma-separated font family list (CSS-style fallback chain)
    // e.g. "ui-monospace, SFMono-Regular, Menlo, monospace" tries each in order
    CTFontRef font = nullptr;
    std::string families = style.fontFamily;
    size_t pos = 0;
    while (!font && pos < families.size()) {
        size_t comma = families.find(',', pos);
        std::string candidate = (comma == std::string::npos)
            ? families.substr(pos)
            : families.substr(pos, comma - pos);
        pos = (comma == std::string::npos) ? families.size() : comma + 1;

        // Trim whitespace
        size_t start = candidate.find_first_not_of(" \t");
        size_t end = candidate.find_last_not_of(" \t");
        if (start == std::string::npos) continue;
        candidate = candidate.substr(start, end - start + 1);

        // Map CSS generic families to macOS font names
        if (candidate == "monospace" || candidate == "ui-monospace") candidate = "Menlo";
        else if (candidate == "sans-serif" || candidate == "system-ui" || candidate == "-apple-system") candidate = "SF Pro";
        else if (candidate == "serif") candidate = "Times New Roman";

        NSString* familyName = [NSString stringWithUTF8String:candidate.c_str()];
        NSDictionary* attributes = @{
            (NSString*)kCTFontFamilyNameAttribute: familyName,
            (NSString*)kCTFontSizeAttribute: @(style.fontSize),
            (NSString*)kCTFontTraitsAttribute: traits
        };

        CTFontDescriptorRef descriptor = CTFontDescriptorCreateWithAttributes((__bridge CFDictionaryRef)attributes);
        CTFontRef candidateFont = CTFontCreateWithFontDescriptor(descriptor, style.fontSize, nullptr);
        CFRelease(descriptor);

        if (candidateFont) {
            // Verify the font actually matched the requested family (CoreText may silently substitute)
            CFStringRef actualFamily = CTFontCopyFamilyName(candidateFont);
            if (actualFamily) {
                NSString* actual = (__bridge NSString*)actualFamily;
                if ([actual isEqualToString:familyName]) {
                    font = candidateFont;
                } else {
                    CFRelease(candidateFont);
                }
                CFRelease(actualFamily);
            } else {
                font = candidateFont;
            }
        }
    }

    if (!font) {
        // Fallback to system font
        font = CTFontCreateWithName(CFSTR("SF Pro"), style.fontSize, nullptr);
    }

    if (!font) {
        // Ultimate fallback
        font = CTFontCreateUIFontForLanguage(kCTFontUIFontSystem, style.fontSize, nullptr);
    }

    // Apply bold/italic as fallback if the descriptor didn't produce the desired traits.
    // Check what the descriptor gave us and only apply missing traits via CTFontCreateCopyWithSymbolicTraits.
    // This avoids double-application (e.g., SemiBold descriptor + Bold trait = too heavy).
    if (font) {
        CTFontSymbolicTraits currentTraits = CTFontGetSymbolicTraits(font);
        CTFontSymbolicTraits desiredTraits = 0;
        if (style.weight >= FontWeight::SemiBold) desiredTraits |= kCTFontBoldTrait;
        if (style.fontStyle == FontStyle::Italic) desiredTraits |= kCTFontItalicTrait;

        CTFontSymbolicTraits missingTraits = desiredTraits & ~currentTraits;
        if (missingTraits != 0) {
            CTFontRef styledFont = CTFontCreateCopyWithSymbolicTraits(font, style.fontSize, nullptr, missingTraits, missingTraits);
            if (styledFont) {
                CFRelease(font);
                font = styledFont;
            }
        }
    }

    _fontCache[key] = (void*)font;
    return (void*)font;
}

TextMetrics CoreTextEngine::Measure(const std::string& text, const TextStyle& style, float maxWidth) {
    TextMetrics metrics;

    if (text.empty()) {
        return metrics;
    }

    // Metric cache lookup. Keys include every field that affects width/height
    // (font, size, constraints, spacing) but not color, decoration, or overflow,
    // which only affect rendering.
    MeasureCacheKey measureKey{
        text, style.fontFamily, style.fontSize, style.weight, style.fontStyle,
        maxWidth, style.letterSpacing, style.lineHeight, style.capTrim
    };
    auto mit = _measureLruMap.find(measureKey);
    if (mit != _measureLruMap.end()) {
        // LRU hit — promote to front
        _measureLruList.splice(_measureLruList.begin(), _measureLruList, mit->second);
        return mit->second->second;
    }

    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) {
        return metrics;
    }

    NSString* string = NSStringFromUTF8(text);

    NSMutableDictionary* attributes = [NSMutableDictionary dictionaryWithDictionary:@{
        (NSString*)kCTFontAttributeName: (__bridge id)font
    }];

    if (style.letterSpacing != 0.0f) {
        attributes[(NSString*)kCTKernAttributeName] = @(style.letterSpacing);
    }
    // Alignment doesn't change measured width/height, but keeping the paragraph
    // style consistent with the Draw path avoids any framesetter divergence.
    CTParagraphStyleRef paragraphStyle = CreateParagraphStyle(style.lineHeight, style.textAlign);
    if (paragraphStyle) {
        attributes[(NSString*)kCTParagraphStyleAttributeName] = (__bridge id)paragraphStyle;
        CFRelease(paragraphStyle);
    }

    NSAttributedString* attrString = [[NSAttributedString alloc] initWithString:string
                                                                     attributes:attributes];

    // Always measure with CTLine first for consistent height with Draw
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attrString);

    CGFloat ascent, descent, leading;
    double lineWidth = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);

    CFRelease(line);

    // Cap-mass-centered layout box geometry (matches DirectWriteEngine on
    // Windows). The box is sized symmetrically around the cap visual centre
    // so flex-centered text lands at the box centre regardless of font.
    //
    //   symPad     = max(ascent - capHeight, descent)
    //   boxHeight  = capHeight + 2*symPad                              (single, natural)
    //              = lineHeight                                        (single, explicit lh)
    //              = capHeight + 2*symPad + (N-1)*(ascent + descent)   (multi-line, natural)
    //              = N * lineHeight                                    (multi-line, explicit lh)
    //
    // For textBoxTrim:"cap" we collapse to the cap-trimmed box (capHeight, no
    // outer padding). The Draw paths shift glyphs so the cap-line lands at
    // (boxHeight - capHeight) / 2 in non-capTrim mode and at 0 in capTrim.
    CGFloat ctCapHeight = CTFontGetCapHeight(font);
    float capH = static_cast<float>(ctCapHeight);
    if (capH <= 0.0f) capH = style.fontSize * 0.7f;  // Defensive — icon fonts may report 0.
    float aboveCap = static_cast<float>(ascent) - capH;
    if (aboveCap < 0.0f) aboveCap = 0.0f;
    float belowBase = static_cast<float>(descent);
    if (belowBase < 0.0f) belowBase = 0.0f;
    float symPad = std::max(aboveCap, belowBase);

    bool hasNewlines = text.find('\n') != std::string::npos;
    bool wrapsMulti = (maxWidth > 0 && lineWidth > maxWidth) || hasNewlines;

    if (wrapsMulti) {
        // Multi-line. Use the framesetter just to discover the line count;
        // the box height is computed from font metrics so single-line and
        // multi-line callers share one geometry rule.
        CTFramesetterRef framesetter = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)attrString);
        float frameMaxWidth = maxWidth > 0 ? maxWidth : (hasNewlines ? 10000.0f : 0.0f);
        CGSize constraints = CGSizeMake(frameMaxWidth, CGFLOAT_MAX);
        CGSize suggestedSize = CTFramesetterSuggestFrameSizeWithConstraints(framesetter, CFRangeMake(0, 0), nullptr, constraints, nullptr);

        // Probe the framesetter for line count + baseline positions via the
        // resulting frame.
        CGMutablePathRef path = CGPathCreateMutable();
        CGPathAddRect(path, nullptr, CGRectMake(0, 0, frameMaxWidth, suggestedSize.height));
        CTFrameRef frame = CTFramesetterCreateFrame(framesetter, CFRangeMake(0, 0), path, nullptr);
        CFArrayRef lines = CTFrameGetLines(frame);
        int lineCount = static_cast<int>(CFArrayGetCount(lines));
        if (lineCount < 1) lineCount = 1;
        // First-to-last baseline distance as the framesetter actually laid
        // it out. The per-line advance includes the font's LEADING on top of
        // ascent+descent (~3.2px at fs13 SF Pro), so deriving the span from
        // line origins is the only way to match the drawn ink; any
        // ascent+descent arithmetic under-reserves by leading per line.
        float baselineSpan = 0.0f;
        if (lineCount > 1) {
            std::vector<CGPoint> lineOrigins(lineCount);
            CTFrameGetLineOrigins(frame, CFRangeMake(0, 0), lineOrigins.data());
            baselineSpan = static_cast<float>(lineOrigins[0].y - lineOrigins[lineCount - 1].y);
            if (baselineSpan < 0.0f) baselineSpan = 0.0f;
        }
        CFRelease(frame);
        CGPathRelease(path);
        CFRelease(framesetter);

        metrics.width = static_cast<float>(suggestedSize.width);
        if (style.capTrim) {
            if (style.lineHeight > capH) {
                // Explicit lineHeight: box = N * lineHeight, matching the
                // single-line capTrim rule so both stay on one rhythm.
                metrics.height = style.lineHeight * static_cast<float>(lineCount);
            } else {
                // Natural capTrim: box spans the first line's cap top to the
                // LAST baseline, using the frame's actual baseline span. The
                // previous capHeight * lineCount under-reserved by roughly
                // (N-1) * (ascent + descent + leading - capHeight) (~8px/line
                // at fs13) and every wrapped default-<Text> spilled past its
                // Yoga box onto whatever sat below (#420 finding B).
                // The final descender still paints below the box, matching
                // single-line capTrim semantics.
                metrics.height = capH + baselineSpan;
            }
            metrics.capTrimOffset = static_cast<float>(ascent) - capH;
        } else if (style.lineHeight > 0.0f) {
            metrics.height = style.lineHeight * static_cast<float>(lineCount);
        } else {
            // Natural multi-line: symPad above the first cap line, symPad
            // below the LAST baseline, the frame's actual baseline span in
            // between. The old (lineCount-1)*(ascent+descent) arithmetic
            // ignored the font's leading, which the framesetter DOES add to
            // every line advance (~3.2px at fs13 SF Pro) — so every wrapped
            // non-capTrim box (BodyText prose, multiline TextInput) came out
            // (N-1)*leading shorter than its drawn content. In auto-growing
            // inputs that surfaced as "each new line clips a little more and
            // the field turns scrollable" (AI Image Generator prompt field).
            metrics.height = capH + 2.0f * symPad + baselineSpan;
        }
    } else {
        // Single-line.
        metrics.width = static_cast<float>(lineWidth);
        if (maxWidth > 0 && metrics.width > maxWidth) {
            metrics.width = maxWidth;
        }

        if (style.capTrim) {
            // Cap-trim — box is just capHeight (or lineHeight if larger,
            // matching the wrap path so single-line and wrapped capTrim Text
            // stay on the same vertical rhythm).
            metrics.capTrimOffset = static_cast<float>(ascent) - capH;
            metrics.height = (style.lineHeight > capH) ? style.lineHeight : capH;
        } else if (style.lineHeight > 0.0f) {
            metrics.height = style.lineHeight;
        } else {
            metrics.height = capH + 2.0f * symPad;
        }
    }

    // Store in LRU cache, evicting oldest if full.
    if (_measureLruList.size() >= MAX_MEASURE_CACHE_SIZE) {
        auto& last = _measureLruList.back();
        _measureLruMap.erase(last.first);
        _measureLruList.pop_back();
    }
    _measureLruList.emplace_front(measureKey, metrics);
    _measureLruMap[measureKey] = _measureLruList.begin();

    return metrics;
}

float CoreTextEngine::GetFramesetterAscentInflation(const TextStyle& style) {
    if (style.lineHeight <= 0.0f) return 0.0f;

    InflatedAscentKey key{style.fontFamily, style.fontSize, style.weight, style.fontStyle, style.lineHeight};
    auto cached = _inflatedAscentCache.find(key);
    if (cached != _inflatedAscentCache.end()) return cached->second;

    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) {
        _inflatedAscentCache[key] = 0.0f;
        return 0.0f;
    }

    // Natural ascent: free-standing CTLine ignores paragraph style and
    // reports the font's intrinsic typographic ascent for "M" (the run is
    // single-glyph so we don't pay any layout cost beyond glyph lookup).
    NSString* probeNS = @"M";
    NSDictionary* baseAttrs = @{ (NSString*)kCTFontAttributeName: (__bridge id)font };
    NSAttributedString* baseStr = [[NSAttributedString alloc] initWithString:probeNS attributes:baseAttrs];
    CTLineRef baseLine = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)baseStr);
    CGFloat naturalAscent = 0, naturalDescent = 0, naturalLeading = 0;
    CTLineGetTypographicBounds(baseLine, &naturalAscent, &naturalDescent, &naturalLeading);
    CFRelease(baseLine);

    if (style.lineHeight <= naturalAscent + naturalDescent) {
        // No inflation needed at this lineHeight.
        _inflatedAscentCache[key] = 0.0f;
        return 0.0f;
    }

    // Inflated ascent: rebuild the same line with paragraph minLineHeight
    // matching the requested style, then read what CoreText reports for
    // the line's typographic ascent. This is the value the framesetter
    // actually uses to position the baseline.
    CTParagraphStyleSetting settings[2];
    CGFloat minLH = style.lineHeight;
    CGFloat maxLH = style.lineHeight;
    settings[0] = {kCTParagraphStyleSpecifierMinimumLineHeight, sizeof(CGFloat), &minLH};
    settings[1] = {kCTParagraphStyleSpecifierMaximumLineHeight, sizeof(CGFloat), &maxLH};
    CTParagraphStyleRef para = CTParagraphStyleCreate(settings, 2);
    NSDictionary* paraAttrs = @{
        (NSString*)kCTFontAttributeName: (__bridge id)font,
        (NSString*)kCTParagraphStyleAttributeName: (__bridge id)para,
    };
    CFRelease(para);
    NSAttributedString* paraStr = [[NSAttributedString alloc] initWithString:probeNS attributes:paraAttrs];
    CTFramesetterRef framesetter = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)paraStr);
    CGSize sz = CTFramesetterSuggestFrameSizeWithConstraints(framesetter, CFRangeMake(0, 0), nullptr,
                                                             CGSizeMake(10000.0f, CGFLOAT_MAX), nullptr);
    CGMutablePathRef path = CGPathCreateMutable();
    CGPathAddRect(path, nullptr, CGRectMake(0, 0, 10000.0f, sz.height));
    CTFrameRef frame = CTFramesetterCreateFrame(framesetter, CFRangeMake(0, 0), path, nullptr);
    CFArrayRef lines = CTFrameGetLines(frame);
    float offset = 0.0f;
    if (CFArrayGetCount(lines) > 0) {
        CTLineRef inflatedLine = (CTLineRef)CFArrayGetValueAtIndex(lines, 0);
        CGFloat infAsc = 0, infDes = 0, infLead = 0;
        CTLineGetTypographicBounds(inflatedLine, &infAsc, &infDes, &infLead);
        offset = static_cast<float>(infAsc - naturalAscent);
    }
    CFRelease(frame);
    CGPathRelease(path);
    CFRelease(framesetter);

    if (offset < 0.0f) offset = 0.0f;
    _inflatedAscentCache[key] = offset;
    return offset;
}

// Cap-line offset from layout-box top for a single-line render. Matches
// DirectWriteEngine's implementation so JS-side callers see one rule across
// platforms. textBoxTrim:"cap" → 0 (or cap-centered when an explicit
// lineHeight grows the box past capHeight); explicit lineHeight →
// max(0, (lineHeight-capHeight)/2); natural → max(ascent-capHeight, descent).
float CoreTextEngine::GetSingleLineHalfLeadingOffset(const TextStyle& style) {
    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return 0.0f;
    float capH = static_cast<float>(CTFontGetCapHeight(font));
    if (capH <= 0.0f) capH = style.fontSize * 0.7f;
    if (style.capTrim) {
        // capTrim + explicit lineHeight: the box is lineHeight tall (see
        // Measure), so pin the cap mass to the box centre instead of the top.
        // Pure capTrim (box == capHeight) keeps the cap at the top. the issue tracker
        // ui-audit TB4: the old unconditional 0 top-anchored the glyphs in
        // any lineHeight-sized capTrim box.
        if (style.lineHeight > capH) {
            return (style.lineHeight - capH) * 0.5f;
        }
        return 0.0f;
    }
    if (style.lineHeight > 0.0f) {
        return std::max(0.0f, (style.lineHeight - capH) * 0.5f);
    }
    float ascent = static_cast<float>(CTFontGetAscent(font));
    float descent = static_cast<float>(CTFontGetDescent(font));
    float aboveCap = std::max(0.0f, ascent - capH);
    float belowBase = std::max(0.0f, descent);
    return std::max(aboveCap, belowBase);
}

FontMetrics CoreTextEngine::GetFontMetrics(const TextStyle& style) {
    FontMetrics out;
    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return out;
    out.ascent = static_cast<float>(CTFontGetAscent(font));
    out.descent = static_cast<float>(CTFontGetDescent(font));
    out.capHeight = static_cast<float>(CTFontGetCapHeight(font));
    out.xHeight = static_cast<float>(CTFontGetXHeight(font));
    // The framesetter's natural line advance is ascent + descent + leading;
    // exposing it lets JS compute true multi-line heights (max-lines caps,
    // auto-grow bounds). Pinned end-to-end by text-input-autogrow-fit tests.
    out.leading = GetWrapLeading((void*)font);
    return out;
}

float CoreTextEngine::GetWrapLeading(void* fontPtr) {
    auto it = _wrapLeadingCache.find(fontPtr);
    if (it != _wrapLeadingCache.end()) return it->second;

    CTFontRef font = (CTFontRef)fontPtr;
    float leading = 0.0f;
    // Two-line probe: the distance between consecutive framesetter line
    // origins IS the engine's natural advance. CTFontGetLeading cannot be
    // used here — it reports 0 for SF Pro even though the framesetter
    // advances ~3.2px beyond ascent+descent at fs13.
    NSDictionary* attrs = @{ (NSString*)kCTFontAttributeName: (__bridge id)font };
    NSAttributedString* probe = [[NSAttributedString alloc] initWithString:@"M\nM" attributes:attrs];
    CTFramesetterRef framesetter = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)probe);
    CGSize sz = CTFramesetterSuggestFrameSizeWithConstraints(
        framesetter, CFRangeMake(0, 0), nullptr, CGSizeMake(10000.0f, CGFLOAT_MAX), nullptr);
    CGMutablePathRef path = CGPathCreateMutable();
    CGPathAddRect(path, nullptr, CGRectMake(0, 0, 10000.0f, sz.height));
    CTFrameRef frame = CTFramesetterCreateFrame(framesetter, CFRangeMake(0, 0), path, nullptr);
    CFArrayRef lines = CTFrameGetLines(frame);
    if (CFArrayGetCount(lines) >= 2) {
        CGPoint origins[2];
        CTFrameGetLineOrigins(frame, CFRangeMake(0, 2), origins);
        float advance = static_cast<float>(origins[0].y - origins[1].y);
        float natural = static_cast<float>(CTFontGetAscent(font) + CTFontGetDescent(font));
        leading = advance - natural;
        if (leading < 0.0f) leading = 0.0f;
    }
    CFRelease(frame);
    CGPathRelease(path);
    CFRelease(framesetter);

    _wrapLeadingCache[fontPtr] = leading;
    return leading;
}

// Y delta to add to the draw origin so the rendered FIRST baseline lands at
// the cap-centered target within the layout box:
//   capTrim         → baseline at capHeight (box bottom); with an explicit
//                     lineHeight > capHeight the box is lineHeight tall, so
//                     the target moves to (lineHeight + capHeight) / 2
//                     (cap-centered in the slot, ui-audit TB4)
//   explicit lh     → baseline at (lineHeight + capHeight) / 2
//   natural         → baseline at symPad + capHeight
// CTLine places the baseline at the LINE's ascent from the draw origin, and
// that is the max over its runs: a glyph SF Pro lacks (⌘ ⇧ ⌥, CJK, emoji)
// comes from a fallback font whose ascent is taller, which dropped the whole
// run by the difference ("⌘1" sat 2 pt below "1" at fs 13). The target stays
// on the PRIMARY font's cap geometry, so the shift is `baselineTarget -
// lineAscent`, with lineAscent from CTLineGetTypographicBounds of the line
// being drawn. For explicit lineHeight with paragraph minLineHeight,
// the framesetter inflates the first line's reported ascent; that's handled by
// GetWrapDrawOriginShift below.
float CoreTextEngine::GetHalfLeadingOffset(const TextStyle& style, float lineAscent) {
    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return 0.0f;
    float capH = static_cast<float>(CTFontGetCapHeight(font));
    if (capH <= 0.0f) capH = style.fontSize * 0.7f;
    float ascent = static_cast<float>(CTFontGetAscent(font));
    float baselineTarget;
    if (style.capTrim) {
        baselineTarget = (style.lineHeight > capH)
            ? (style.lineHeight + capH) * 0.5f
            : capH;
    } else if (style.lineHeight > 0.0f) {
        baselineTarget = (style.lineHeight + capH) * 0.5f;
    } else {
        float descent = static_cast<float>(CTFontGetDescent(font));
        float aboveCap = std::max(0.0f, ascent - capH);
        float belowBase = std::max(0.0f, descent);
        baselineTarget = std::max(aboveCap, belowBase) + capH;
    }
    return baselineTarget - lineAscent;
}

// Y delta for the wrap-path texture so the first line baseline (which the
// framesetter places at the inflated ascent when paragraph minLineHeight is
// set) lands at the cap-centered target. The texture is built using
// framesetter origins, so we just shift the whole texture by this amount when
// blitting to screen. Natural multi-line and capTrim multi-line have no
// inflation and reuse the single-line shift.
float CoreTextEngine::GetWrapHalfLeadingOffset(const TextStyle& style, float /*unusedNatural*/) {
    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return 0.0f;
    float capH = static_cast<float>(CTFontGetCapHeight(font));
    if (capH <= 0.0f) capH = style.fontSize * 0.7f;
    float ascent = static_cast<float>(CTFontGetAscent(font));
    float baselineTarget;
    if (style.capTrim) {
        // Mirror the single-line rule: cap-centered when lineHeight grows the
        // per-line slot past capHeight (ui-audit TB4), cap-at-top otherwise.
        baselineTarget = (style.lineHeight > capH)
            ? (style.lineHeight + capH) * 0.5f
            : capH;
    } else if (style.lineHeight > 0.0f) {
        baselineTarget = (style.lineHeight + capH) * 0.5f;
    } else {
        float descent = static_cast<float>(CTFontGetDescent(font));
        float aboveCap = std::max(0.0f, ascent - capH);
        float belowBase = std::max(0.0f, descent);
        baselineTarget = std::max(aboveCap, belowBase) + capH;
    }
    // The framesetter inflates the first line's ascent when paragraph
    // minLineHeight is set; account for that so the shift is relative to the
    // ACTUAL native baseline the framesetter chose, not the natural one.
    float nativeBaseline = ascent + GetFramesetterAscentInflation(style);
    return baselineTarget - nativeBaseline;
}

// Cap-centered first-baseline target for NATURAL mode (no explicit
// lineHeight, non-capTrim): symPad + capHeight from the box top. Used with
// the frame's ACTUAL first-baseline position to compute the wrap-path blit
// shift. GetWrapHalfLeadingOffset assumes the framesetter places the first
// baseline at the natural ascent, but in natural mode CoreText puts the
// font's leading ABOVE the first line (first baseline = ascent + leading,
// ~3.2px at fs13 SF Pro), so the assumption-based shift drew every wrapped
// natural-mode block a leading lower than the single-line path — visible as
// the whole text dropping a couple pixels the moment a multiline input's
// render switches from the stripped single-line path to the framesetter
// (#420 follow-up; AI Image Generator prompt field).
static float NaturalBaselineTarget(CTFontRef font, float fontSize) {
    float capH = static_cast<float>(CTFontGetCapHeight(font));
    if (capH <= 0.0f) capH = fontSize * 0.7f;
    float ascent = static_cast<float>(CTFontGetAscent(font));
    float descent = static_cast<float>(CTFontGetDescent(font));
    float symPad = std::max(std::max(0.0f, ascent - capH), std::max(0.0f, descent));
    return symPad + capH;
}

// The attribute that marks a segment's line-through (CoreText has none): a
// glyph run that carries it is struck in its own colour.
static NSString* const kMagerieStrikeAttribute = @"MagerieStrike";

// Helper: draw strikethrough line into a CG context (white, to be tinted by shader)
static void DrawStrikethroughLine(CGContextRef ctx, CGFloat x, CGFloat baselineY, CGFloat ascent, CGFloat width, CGFloat fontSize) {
    CGFloat thickness = std::max((CGFloat)1.0, fontSize / 18.0);
    // Position at ~40% of ascent above baseline (midpoint of lowercase letters)
    CGFloat y = baselineY + ascent * 0.4 - thickness / 2.0;
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
    CGContextFillRect(ctx, CGRectMake(x, y, width, thickness));
}

// The segments draw's line-through: each glyph run of `line` marked
// kMagerieStrikeAttribute gets the line over its own advance, in its own
// colour (the segments draw bakes colours into its texture, so a white line
// would stay white).
static void DrawSegmentStrikes(CGContextRef ctx, CTLineRef line, CGFloat x, CGFloat baselineY, CGFloat lineAscent, CGFloat fontSize) {
    CFArrayRef runs = CTLineGetGlyphRuns(line);
    CGFloat thickness = std::max((CGFloat)1.0, fontSize / 18.0);
    CGFloat y = baselineY + lineAscent * 0.4 - thickness / 2.0;
    for (CFIndex i = 0; i < CFArrayGetCount(runs); i++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, i);
        NSDictionary* attrs = (__bridge NSDictionary*)CTRunGetAttributes(run);
        if (![attrs[kMagerieStrikeAttribute] boolValue]) continue;
        if (CTRunGetGlyphCount(run) == 0) continue;
        CGPoint first;
        CTRunGetPositions(run, CFRangeMake(0, 1), &first);
        double width = CTRunGetTypographicBounds(run, CFRangeMake(0, 0), nullptr, nullptr, nullptr);
        CGColorRef colour = (__bridge CGColorRef)attrs[(NSString*)kCTForegroundColorAttributeName];
        if (colour) CGContextSetFillColorWithColor(ctx, colour);
        else CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
        CGContextFillRect(ctx, CGRectMake(x + first.x, y, width, thickness));
    }
}

void CoreTextEngine::SetContentScale(float scale) {
    // Clamp to reasonable range (1.0 = no zoom, 8.0 = max zoom compensation)
    float clamped = std::max(1.0f, std::min(scale, 8.0f));
    if (std::abs(clamped - _contentScale) < 0.001f) return;

    _contentScale = clamped;

    // All text needs rasterizing again at the new scale.
    ClearTextures();

    // Recreate glyph atlas at new raster scale
    _glyphAtlas = std::make_unique<GlyphAtlas>(_device, 2.0f * clamped);
}

void CoreTextEngine::BeginFrame() {
    _frame++;
    if (_glyphAtlas) _glyphAtlas->BeginFrame();
}

float CoreTextEngine::GetContentScale() const {
    return _contentScale;
}

// Rasterize `text` into a standalone RGBA image texture (#419 Text node). Unlike
// Draw (which caches a WHITE-glyph texture and tints it via the shader at
// composite time), this bakes style.color into the pixels and returns the
// texture to the caller - it is an IMAGE SOURCE, not composited UI text. Output
// is PREMULTIPLIED RGBA on a transparent background (CoreGraphics'
// kCGImageAlphaPremultipliedLast), matching the image-pipeline convention:
// generators store premultiplied and the Video Render bake un-premultiplies on
// readback. Rendered at 1 px per point (predictable for an image source; no
// _contentScale). `padding` adds that many transparent pixels of margin per side.
RenderedTextTexture CoreTextEngine::RenderToTexture(const std::string& text, const TextStyle& style,
                                                    float maxWidth, int padding) {
    RenderedTextTexture out;
    if (text.empty()) return out;
    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return out;
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
    if (!device) return out;

    NSString* string = NSStringFromUTF8(text);
    if (!string || string.length == 0) return out;

    // Foreground = the actual text color, baked into the raster (no shader tint).
    CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
    CGFloat comps[] = { style.color.r, style.color.g, style.color.b, style.color.a };
    CGColorRef fg = CGColorCreate(rgb, comps);
    CGColorSpaceRelease(rgb);   // fg retains its colorspace
    NSMutableDictionary* attrs = [NSMutableDictionary dictionaryWithDictionary:@{
        (NSString*)kCTFontAttributeName: (__bridge id)font,
        (NSString*)kCTForegroundColorAttributeName: (__bridge id)fg,
    }];
    CGColorRelease(fg);
    if (style.letterSpacing != 0.0f) attrs[(NSString*)kCTKernAttributeName] = @(style.letterSpacing);
    if (style.textDecoration & 1) attrs[(NSString*)kCTUnderlineStyleAttributeName] = @(kCTUnderlineStyleSingle);
    CTParagraphStyleRef para = CreateParagraphStyle(style.lineHeight, style.textAlign);
    if (para) { attrs[(NSString*)kCTParagraphStyleAttributeName] = (__bridge id)para; CFRelease(para); }

    NSAttributedString* attr = [[NSAttributedString alloc] initWithString:string attributes:attrs];

    // Lay out via the framesetter (handles wrap + newlines + alignment). maxWidth
    // > 0 wraps; otherwise a generous width keeps it on one line (honouring \n).
    const bool hasNewlines = text.find('\n') != std::string::npos;
    const float layoutWidth = maxWidth > 0.0f ? maxWidth : (hasNewlines ? 10000.0f : 1000000.0f);
    CTFramesetterRef fs = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)attr);
    CGSize suggested = CTFramesetterSuggestFrameSizeWithConstraints(
        fs, CFRangeMake(0, 0), nullptr, CGSizeMake(layoutWidth, CGFLOAT_MAX), nullptr);

    // Center/right alignment positions each line within the full layout width, so
    // the raster must span it or aligned glyphs clip; left stays tight to content.
    float widthPts = static_cast<float>(suggested.width);
    if (style.textAlign != TextAlign::Left && maxWidth > 0.0f && layoutWidth > widthPts) {
        widthPts = layoutWidth;
    }
    const int pad = std::max(0, padding);
    const float heightPts = std::ceil(static_cast<float>(suggested.height));
    constexpr int kMaxTextureDim = 16384;   // Metal's max 2D dimension
    int texW = std::min(std::max(static_cast<int>(std::ceil(widthPts)) + pad * 2, 1), kMaxTextureDim);
    int texH = std::min(std::max(static_cast<int>(heightPts) + pad * 2, 1), kMaxTextureDim);

    // Premultiplied RGBA, transparent background (the pipeline's image convention).
    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(nullptr, texW, texH, 8, texW * 4, cs,
        kCGBitmapByteOrderDefault | kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(cs);
    if (!ctx) { CFRelease(fs); return out; }
    CGContextClearRect(ctx, CGRectMake(0, 0, texW, texH));
    CGContextSetTextMatrix(ctx, CGAffineTransformIdentity);

    // Frame path is the content box inset by `pad`; CTFrameDraw lays lines
    // top-down within it (CG bottom-left coords), so the text sits `pad` px below
    // the bitmap top with a matching margin all around.
    CGMutablePathRef path = CGPathCreateMutable();
    CGPathAddRect(path, nullptr, CGRectMake(pad, pad, widthPts, heightPts));
    CTFrameRef frame = CTFramesetterCreateFrame(fs, CFRangeMake(0, 0), path, nullptr);
    CTFrameDraw(frame, ctx);
    CFRelease(frame);
    CGPathRelease(path);
    CFRelease(fs);

    MTLTextureDescriptor* desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                                    width:texW
                                                                                   height:texH
                                                                                mipmapped:NO];
    desc.usage = MTLTextureUsageShaderRead;
    id<MTLTexture> texture = [device newTextureWithDescriptor:desc];
    if (!texture) { CGContextRelease(ctx); return out; }
    void* data = CGBitmapContextGetData(ctx);
    [texture replaceRegion:MTLRegionMake2D(0, 0, texW, texH)
               mipmapLevel:0
                 withBytes:data
               bytesPerRow:texW * 4];
    CGContextRelease(ctx);

    out.texture = (__bridge_retained void*)texture;   // +1 to the caller (registry owns it)
    out.width = texW;
    out.height = texH;
    return out;
}

// Helper: hash a Color to uint32 for cache key
static uint32_t HashColor(const Color& c) {
    uint8_t r = static_cast<uint8_t>(c.r * 255);
    uint8_t g = static_cast<uint8_t>(c.g * 255);
    uint8_t b = static_cast<uint8_t>(c.b * 255);
    uint8_t a = static_cast<uint8_t>(c.a * 255);
    return (uint32_t(r) << 24) | (uint32_t(g) << 16) | (uint32_t(b) << 8) | uint32_t(a);
}

void CoreTextEngine::Draw(IRenderer& renderer, const std::string& text, const TextStyle& style, const Point& origin, float maxWidth) {
    if (text.empty()) return;

    // An aligned line that fits draws as a left line at its flush offset: the
    // framesetter puts the leading above the first line, which the wrap
    // path's blit shift does not assume (#1120).
    if (style.textAlign != TextAlign::Left && maxWidth > 0.0f && text.find('\n') == std::string::npos) {
        TextStyle left = style;
        left.textAlign = TextAlign::Left;
        float lineWidth = Measure(text, left, 0.0f).width;
        if (lineWidth <= maxWidth) {
            float free = maxWidth - lineWidth;
            Point flushed = origin;
            flushed.x += (style.textAlign == TextAlign::Center) ? free * 0.5f : free;
            Draw(renderer, text, left, flushed, maxWidth);
            return;
        }
    }

    // Round maxWidth to avoid cache misses from floating point precision
    float roundedMaxWidth = std::round(maxWidth);

    // Check texture cache first
    TextureCacheKey cacheKey{text, style.fontFamily, style.fontSize, style.weight, style.fontStyle, roundedMaxWidth, style.numberOfLines, style.overflow, style.letterSpacing, style.lineHeight, style.textDecoration, HashColor(style.color), style.textAlign, style.capTrim};

    if (const CachedTexture* hit = FindTexture(cacheKey)) {
        const CachedTexture& cached = *hit;
        float drawX = origin.x - cached.paddingPts;
        float drawY = origin.y - cached.paddingPts + cached.halfLeadingY;
        if (s_debugLogDraw) {
            fprintf(stderr, "[CoreText][texhit]  \"%.20s\" origin=(%.3f,%.3f) drawY=%.4f halfLead=%.4f pad=%.4f dispH=%.4f\n",
                text.c_str(), origin.x, origin.y, drawY, cached.halfLeadingY, cached.paddingPts, cached.displayHeight);
        }
        Rect textRect(drawX, drawY, cached.displayWidth, cached.displayHeight);
        renderer.DrawTexturedQuad(textRect, cached.texture, style.color);
        return;
    }

    // A line shaped by an earlier draw (#1116): emit its atlas quads. Valid
    // only where the full path below would take the plain single-line atlas
    // branch: the key rounds maxWidth, so the routing is re-run with this
    // draw's own width (a line wider than it truncates or wraps).
    TextureCacheKey lineKey = cacheKey;
    lineKey.colorHash = 0;
    // EmitAtlasLine draws through MetalRenderer, as DrawViaGlyphAtlas does.
    const bool metalRenderer = dynamic_cast<MetalRenderer*>(&renderer) != nullptr;
    const bool atlasEligible = metalRenderer && _glyphAtlas && style.color.a >= 0.99f &&
                               (style.textDecoration == 0 || style.textDecoration == 1);
    if (atlasEligible) {
        auto lineIt = _atlasLineMap.find(lineKey);
        // The routing below, for this draw: an entry exists only for a line
        // without newlines that took the single-line branch.
        auto singleLine = [&](double lineWidth) {
            bool truncates = style.numberOfLines == 1 && maxWidth > 0 &&
                             (style.overflow == TextOverflowMode::Ellipsis || lineWidth > maxWidth);
            bool wraps = !truncates && ((maxWidth > 0 && lineWidth > maxWidth) ||
                                        (style.textAlign != TextAlign::Left && maxWidth > 0));
            return !truncates && !wraps;
        };
        if (lineIt != _atlasLineMap.end() && singleLine(lineIt->second->second.lineWidth)) {
            _atlasLineList.splice(_atlasLineList.begin(), _atlasLineList, lineIt->second);
            const AtlasLine& cachedLine = lineIt->second->second;
            _atlasLineHits++;
            Point adjOrigin = origin;
            adjOrigin.y += GetHalfLeadingOffset(style, static_cast<float>(cachedLine.ascent));
            if (s_debugLogDraw) {
                fprintf(stderr, "[CoreText][atlas-line hit] \"%.20s\" origin=(%.3f,%.3f) a=%.4f baseline=%.4f\n",
                    text.c_str(), adjOrigin.x, adjOrigin.y, cachedLine.ascent, adjOrigin.y + cachedLine.ascent);
            }
            EmitAtlasLine(renderer, cachedLine, adjOrigin, style.color);
            if (style.textDecoration == 1) {
                // The underline the shaping branch below draws for this line.
                CTFontRef runFont = (CTFontRef)GetFont(style);
                float ulPosition = runFont ? static_cast<float>(CTFontGetUnderlinePosition(runFont)) : -1.5f;
                float ulThickness = runFont ? static_cast<float>(CTFontGetUnderlineThickness(runFont)) : 1.0f;
                if (ulThickness < 1.0f) ulThickness = 1.0f;
                float baselineWorldY = adjOrigin.y + static_cast<float>(cachedLine.ascent);
                float ulY = baselineWorldY - ulPosition;
                Rect ulRect(adjOrigin.x, ulY, static_cast<float>(cachedLine.lineWidth), ulThickness);
                renderer.FillRect(ulRect, style.color);
            }
            return;
        }
    }

    // Cache miss - render the text
    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return;

    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;

    // Convert UTF-8 string to NSString
    NSString* string = NSStringFromUTF8(text);
    if (!string || string.length == 0) {
        return;
    }

    // Create attributed string with font - render WHITE text, shader applies tint
    CGColorSpaceRef textColorSpace = CGColorSpaceCreateDeviceRGB();
    CGFloat whiteComponents[] = {1.0, 1.0, 1.0, 1.0};
    CGColorRef whiteColor = CGColorCreate(textColorSpace, whiteComponents);
    CGColorSpaceRelease(textColorSpace);

    NSMutableDictionary* attributes = [NSMutableDictionary dictionaryWithDictionary:@{
        (NSString*)kCTFontAttributeName: (__bridge id)font,
        (NSString*)kCTForegroundColorAttributeName: (__bridge id)whiteColor
    }];
    CGColorRelease(whiteColor);

    // Letter spacing (kerning)
    if (style.letterSpacing != 0.0f) {
        attributes[(NSString*)kCTKernAttributeName] = @(style.letterSpacing);
    }

    // Underline (CoreText native attribute)
    if (style.textDecoration & 1) {
        attributes[(NSString*)kCTUnderlineStyleAttributeName] = @(kCTUnderlineStyleSingle);
    }
    // Note: Strikethrough is drawn manually after CTLineDraw (CoreText has no native strikethrough attribute)

    // Line height + alignment (via paragraph style). Alignment is honoured on
    // the framesetter/wrap path (each line is aligned within maxWidth); the
    // needsWrapping condition below routes aligned text through that path even
    // when it fits on one line so short aligned strings still get positioned.
    CTParagraphStyleRef paragraphStyle = CreateParagraphStyle(style.lineHeight, style.textAlign);
    if (paragraphStyle) {
        attributes[(NSString*)kCTParagraphStyleAttributeName] = (__bridge id)paragraphStyle;
        CFRelease(paragraphStyle);
    }

    NSAttributedString* attrString = [[NSAttributedString alloc] initWithString:string
                                                                     attributes:attributes];

    // Render at 2x * contentScale for Retina sharpness + zoom compensation.
    // contentScale > 1.0 when the viewport is zoomed in, so text textures have
    // enough detail to stay crisp when the GPU scales them up via SharedTransform.
    CGFloat scale = 2.0 * _contentScale;
    // Scale padding proportionally so clipping margin stays ~1pt visually
    const int pixelPadding = static_cast<int>(std::ceil(2.0 * _contentScale));
    float paddingPts = static_cast<float>(pixelPadding) / scale;

    int texWidth, texHeight;
    CGContextRef context = nullptr;
    CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
    CGBitmapInfo bitmapInfo = kCGBitmapByteOrderDefault | kCGImageAlphaPremultipliedLast;

    // First measure with CTLine to see if text fits in single line
    CTLineRef measureLine = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attrString);
    CGFloat ascent, descent, leading;
    double lineWidth = CTLineGetTypographicBounds(measureLine, &ascent, &descent, &leading);

    // Determine rendering mode:
    // - numberOfLines == 1 must NEVER reach the wrap branch: the measure path
    //   already sized the box for a single unwrapped line, so wrapping at draw
    //   paints extra lines OUTSIDE the layout box - spilled over neighboring
    //   dropdown rows in the #435 voice list. Ellipsis overflow truncates
    //   whenever capped (pre-existing behavior); clip overflow truncates only
    //   when the text actually overflows, so a FITTING centered single-line
    //   label keeps its framesetter alignment path below.
    // - Otherwise if text exceeds maxWidth, use wrapping
    bool hasNewlines = text.find('\n') != std::string::npos;
    bool needsTruncation = (style.numberOfLines == 1) && (maxWidth > 0) &&
                           (style.overflow == TextOverflowMode::Ellipsis || lineWidth > maxWidth);
    // Non-left alignment needs the framesetter to position the line within the
    // layout width, so route it through the wrap path even when the text fits
    // on one line (the single-line CTLine path can't apply paragraph alignment).
    bool needsAlignment = (style.textAlign != TextAlign::Left) && (maxWidth > 0);
    bool needsWrapping = !needsTruncation && ((maxWidth > 0 && lineWidth > maxWidth) || hasNewlines || needsAlignment);

    // For newline-only wrapping without a maxWidth, use a generous constraint so framesetter can lay out lines
    float frameMaxWidth = maxWidth > 0 ? maxWidth : (hasNewlines ? 10000.0f : 0.0f);

    // The frame's ACTUAL first-baseline distance from the content top,
    // captured in the wrap branch. Feeds the natural-mode blit shift (see
    // NaturalBaselineTarget).
    float wrapFirstBaseline = -1.0f;

    if (needsTruncation) {
        // Single-line truncation. Token is "..." for ellipsis overflow; clip
        // overflow passes NULL (CTLineCreateTruncatedLine hard-truncates).
        CTLineRef ellipsisToken = nullptr;
        if (style.overflow == TextOverflowMode::Ellipsis) {
            CGColorSpaceRef ellipsisColorSpace = CGColorSpaceCreateDeviceRGB();
            CGFloat ellipsisWhite[] = {1.0, 1.0, 1.0, 1.0};
            CGColorRef ellipsisColor = CGColorCreate(ellipsisColorSpace, ellipsisWhite);
            CGColorSpaceRelease(ellipsisColorSpace);

            NSDictionary* ellipsisAttrs = @{
                (NSString*)kCTFontAttributeName: (__bridge id)font,
                (NSString*)kCTForegroundColorAttributeName: (__bridge id)ellipsisColor
            };
            CGColorRelease(ellipsisColor);

            NSAttributedString* ellipsisString = [[NSAttributedString alloc] initWithString:@"..."
                                                                                 attributes:ellipsisAttrs];
            ellipsisToken = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)ellipsisString);
        }

        // Strip underline attribute before truncating; we draw the underline
        // as a separate FillRect so the main glyphs stay on the glyph-atlas
        // path and we avoid the 1px Y drift that hitting the texture path
        // introduces on hover.
        bool truncOnlyUnderline = (style.textDecoration == 1);
        CTLineRef lineForTruncation = measureLine;
        if (truncOnlyUnderline) {
            NSMutableDictionary* attrsNoUL = [attributes mutableCopy];
            [attrsNoUL removeObjectForKey:(NSString*)kCTUnderlineStyleAttributeName];
            NSAttributedString* stringNoUL = [[NSAttributedString alloc] initWithString:string attributes:attrsNoUL];
            lineForTruncation = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)stringNoUL);
        }

        // Create truncated line
        CTLineRef truncatedLine = CTLineCreateTruncatedLine(lineForTruncation, maxWidth, kCTLineTruncationEnd, ellipsisToken);
        if (ellipsisToken) CFRelease(ellipsisToken);
        if (truncOnlyUnderline && lineForTruncation != measureLine) {
            CFRelease(lineForTruncation);
        }
        CFRelease(measureLine);

        if (!truncatedLine) {
            CGColorSpaceRelease(colorSpace);
            return;
        }

        // Measure truncated line
        CGFloat truncAscent, truncDescent, truncLeading;
        double truncWidth = CTLineGetTypographicBounds(truncatedLine, &truncAscent, &truncDescent, &truncLeading);

        // Underline-only + non-shadow: try atlas path for the truncated line
        // + a FillRect underline, matching the non-truncated branch below.
        bool isShadowRender_t = (style.color.a < 0.99f);
        if (truncOnlyUnderline && !isShadowRender_t && _glyphAtlas) {
            if (DrawViaGlyphAtlas(renderer, (void*)truncatedLine, origin, style.color)) {
                CTFontRef runFont = (CTFontRef)GetFont(style);
                float ulPosition = runFont ? static_cast<float>(CTFontGetUnderlinePosition(runFont)) : -1.5f;
                float ulThickness = runFont ? static_cast<float>(CTFontGetUnderlineThickness(runFont)) : 1.0f;
                if (ulThickness < 1.0f) ulThickness = 1.0f;
                float baselineWorldY = origin.y + static_cast<float>(truncAscent);
                float ulY = baselineWorldY - ulPosition;
                Rect ulRect(origin.x, ulY, static_cast<float>(truncWidth), ulThickness);
                renderer.FillRect(ulRect, style.color);
                CFRelease(truncatedLine);
                CGColorSpaceRelease(colorSpace);
                return;
            }
        }

        texWidth = static_cast<int>(std::ceil(truncWidth * scale)) + (pixelPadding * 2);
        texHeight = static_cast<int>(std::ceil((truncAscent + truncDescent) * scale)) + (pixelPadding * 2);

        if (texWidth <= 0 || texHeight <= 0) {
            CFRelease(truncatedLine);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        context = CGBitmapContextCreate(nullptr, texWidth, texHeight, 8, texWidth * 4, colorSpace, bitmapInfo);
        if (!context) {
            CFRelease(truncatedLine);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        CGContextClearRect(context, CGRectMake(0, 0, texWidth, texHeight));
        CGContextScaleCTM(context, scale, scale);
        CGContextSetTextMatrix(context, CGAffineTransformIdentity);
        // Align text top (baseline - ascent) with the bitmap's top padding so the
        // resulting texture has the text's logical top exactly at origin.y when
        // drawn at (origin.x - paddingPts, origin.y - paddingPts). Using
        // `descent + paddingPts` (bottom-anchored) leaks ceil() slack up to 1/scale
        // into the Y offset, which caused text to appear 1px lower in the texture
        // path than in the glyph atlas path.
        CGFloat displayHeightPts = static_cast<CGFloat>(texHeight) / scale;
        CGFloat truncBaselineY = displayHeightPts - paddingPts - truncAscent;
        CGContextSetTextPosition(context, paddingPts, truncBaselineY);

        CTLineDraw(truncatedLine, context);
        if (style.textDecoration & 2) {
            DrawStrikethroughLine(context, paddingPts, truncBaselineY, truncAscent, truncWidth, style.fontSize);
        }
        CFRelease(truncatedLine);
    } else if (needsWrapping) {
        CFRelease(measureLine);

        CTFramesetterRef framesetter = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)attrString);

        // Get suggested size for the text
        CGSize constraints = CGSizeMake(frameMaxWidth, CGFLOAT_MAX);
        CGSize suggestedSize = CTFramesetterSuggestFrameSizeWithConstraints(framesetter, CFRangeMake(0, 0), nullptr, constraints, nullptr);

        // For center/right alignment the framesetter positions each line inside
        // the full frame width, so the texture must span the whole width or the
        // aligned glyphs land outside the raster and get clipped. Left-aligned
        // text stays tight (suggestedSize.width) as before.
        float rasterWidthPts = static_cast<float>(suggestedSize.width);
        if (style.textAlign != TextAlign::Left && maxWidth > 0 && frameMaxWidth > rasterWidthPts) {
            rasterWidthPts = frameMaxWidth;
        }
        texWidth = static_cast<int>(std::ceil(rasterWidthPts * scale)) + (pixelPadding * 2);
        texHeight = static_cast<int>(std::ceil(suggestedSize.height * scale)) + (pixelPadding * 2);

        // Clamp to Metal's max 2D texture dimension (16384 on every
        // Metal-capable Mac). The full-box-width raster for aligned text can
        // exceed it at high zoom (rasterScale up to 16x), and an oversized
        // descriptor returns nil: cropping the raster degrades gracefully.
        constexpr int kMaxTextureDim = 16384;
        texWidth = std::min(texWidth, kMaxTextureDim);
        texHeight = std::min(texHeight, kMaxTextureDim);

        if (texWidth <= 0 || texHeight <= 0) {
            CFRelease(framesetter);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        context = CGBitmapContextCreate(nullptr, texWidth, texHeight, 8, texWidth * 4, colorSpace, bitmapInfo);
        if (!context) {
            CFRelease(framesetter);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        CGContextClearRect(context, CGRectMake(0, 0, texWidth, texHeight));
        CGContextScaleCTM(context, scale, scale);
        CGContextSetTextMatrix(context, CGAffineTransformIdentity);

        // Create frame to get individual lines
        // Use frameMaxWidth for frame path to ensure consistent line breaking
        // with HitTest/GetLineInfo (see HitTest comment for rationale)
        CGMutablePathRef path = CGPathCreateMutable();
        CGRect textBounds = CGRectMake(0, 0, frameMaxWidth, suggestedSize.height);
        CGPathAddRect(path, nullptr, textBounds);

        CTFrameRef frame = CTFramesetterCreateFrame(framesetter, CFRangeMake(0, 0), path, nullptr);
        CFArrayRef lines = CTFrameGetLines(frame);
        CFIndex lineCount = CFArrayGetCount(lines);

        // Get line origins (in path-relative coordinates, bottom-left origin, Y up)
        std::vector<CGPoint> origins(lineCount);
        CTFrameGetLineOrigins(frame, CFRangeMake(0, 0), origins.data());
        if (lineCount > 0) {
            wrapFirstBaseline = static_cast<float>(suggestedSize.height - origins[0].y);
        }

        // Shift line baselines UP (in CG bottom-up) by the ceil() slack so the
        // first line's text top lands at the bitmap's top padding — matches the
        // glyph atlas path exactly and prevents a 0–1px drop when decoration or
        // wrapping forces the texture path.
        CGFloat displayHeightPts = static_cast<CGFloat>(texHeight) / scale;
        CGFloat topSlack = displayHeightPts - 2 * paddingPts - suggestedSize.height;

        // Draw each line using CTLineDraw
        for (CFIndex i = 0; i < lineCount; i++) {
            CTLineRef line = (CTLineRef)CFArrayGetValueAtIndex(lines, i);

            // Origins are baseline positions in path coords - use directly with padding offset
            CGFloat x = paddingPts + origins[i].x;
            CGFloat y = paddingPts + origins[i].y + topSlack;

            CGContextSetTextPosition(context, x, y);
            CTLineDraw(line, context);

            if (style.textDecoration & 2) {
                CGFloat lineAsc, lineDes, lineLead;
                double lineW = CTLineGetTypographicBounds(line, &lineAsc, &lineDes, &lineLead);
                DrawStrikethroughLine(context, x, y, lineAsc, lineW, style.fontSize);
            }
        }

        CFRelease(frame);
        CGPathRelease(path);
        CFRelease(framesetter);
    } else {
        // Single-line rendering using CTLine (reuse the measureLine we already created)
        CTLineRef line = measureLine;

        // Single-line CTLine ignores paragraph minLineHeight, so without
        // compensation it renders at the natural ascent while the wrap path
        // bakes in lineHeight inflation. GetHalfLeadingOffset picks CSS
        // half-leading for textBoxTrim:"none" (spec-correct centering) and
        // the framesetter probe for textBoxTrim:"cap" (matches the wrap
        // path's cap-line position). The wrap path itself shifts at draw
        // time via GetWrapHalfLeadingOffset to land on the same CSS rule.
        float halfLeadingY = GetHalfLeadingOffset(style, static_cast<float>(ascent));
        Point adjOrigin = origin;
        adjOrigin.y += halfLeadingY;

        // Try glyph atlas path for single-line text without decoration.
        // Skip atlas for shadow renders (alpha < 1) — shadow + main text mix poorly
        // when rendered as individual glyph quads vs. full-string textures.
        bool hasDecoration = (style.textDecoration != 0);
        bool onlyUnderline = (style.textDecoration == 1);  // 1 = underline (no strikethrough)
        bool isShadowRender = (style.color.a < 0.99f);

        // Underline-only + non-shadow: render main text via glyph atlas and draw
        // the underline as a separate FillRect. This avoids the texture path
        // entirely for the main glyphs, which means hovering the breadcrumb
        // doesn't switch rasterization backends — no 1px Y drift on hover.
        // Shadow path still falls through to the bitmap-texture branch below.
        if (onlyUnderline && !isShadowRender && _glyphAtlas) {
            if (s_debugLogDraw) {
                fprintf(stderr, "[CoreText][atlas+ul] \"%.20s\" origin=(%.3f,%.3f) a=%.4f d=%.4f baseline=%.4f\n",
                    text.c_str(), adjOrigin.x, adjOrigin.y, ascent, descent, adjOrigin.y + ascent);
            }
            AtlasLine shaped;
            if (metalRenderer && BuildAtlasLine((void*)line, shaped)) {
                EmitAtlasLine(renderer, shaped, adjOrigin, style.color);
                StoreAtlasLine(lineKey, std::move(shaped));
                // Draw underline as a separate fill rect below the baseline.
                // Use CoreText-reported font metrics so position/thickness track
                // the font's intent at the current size.
                CTFontRef runFont = (CTFontRef)GetFont(style);
                float ulPosition = runFont ? static_cast<float>(CTFontGetUnderlinePosition(runFont)) : -1.5f;
                float ulThickness = runFont ? static_cast<float>(CTFontGetUnderlineThickness(runFont)) : 1.0f;
                if (ulThickness < 1.0f) ulThickness = 1.0f;
                // CoreText underlinePosition is negative (below baseline in CG Y-up).
                // In our Y-down world, "below baseline" means baselineY + |ulPosition|.
                float baselineWorldY = adjOrigin.y + static_cast<float>(ascent);
                float ulY = baselineWorldY - ulPosition;  // ulPosition is negative, so this adds
                Rect ulRect(adjOrigin.x, ulY, static_cast<float>(lineWidth), ulThickness);
                renderer.FillRect(ulRect, style.color);
                CFRelease(line);
                CGColorSpaceRelease(colorSpace);
                return;
            }
        }

        if (!hasDecoration && !isShadowRender && _glyphAtlas) {
            if (s_debugLogDraw) {
                fprintf(stderr, "[CoreText][atlas] \"%.20s\" origin=(%.3f,%.3f) a=%.4f d=%.4f baseline=%.4f\n",
                    text.c_str(), adjOrigin.x, adjOrigin.y, ascent, descent, adjOrigin.y + ascent);
            }
            AtlasLine shaped;
            if (metalRenderer && BuildAtlasLine((void*)line, shaped)) {
                EmitAtlasLine(renderer, shaped, adjOrigin, style.color);
                StoreAtlasLine(lineKey, std::move(shaped));
                CFRelease(line);
                CGColorSpaceRelease(colorSpace);
                return;
            }
        }

        texWidth = static_cast<int>(std::ceil(lineWidth * scale)) + (pixelPadding * 2);
        texHeight = static_cast<int>(std::ceil((ascent + descent) * scale)) + (pixelPadding * 2);

        if (texWidth <= 0 || texHeight <= 0) {
            CFRelease(line);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        context = CGBitmapContextCreate(nullptr, texWidth, texHeight, 8, texWidth * 4, colorSpace, bitmapInfo);
        if (!context) {
            CFRelease(line);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        CGContextClearRect(context, CGRectMake(0, 0, texWidth, texHeight));
        CGContextScaleCTM(context, scale, scale);
        CGContextSetTextMatrix(context, CGAffineTransformIdentity);
        // Top-anchored baseline so the rasterised text top lines up with
        // origin.y exactly (matches the glyph atlas path's Y position — see
        // the truncation branch above for the rationale).
        CGFloat displayHeightPts = static_cast<CGFloat>(texHeight) / scale;
        CGFloat baselineY = displayHeightPts - paddingPts - ascent;
        CGContextSetTextPosition(context, paddingPts, baselineY);

        if (s_debugLogDraw) {
            float drawYWorld = origin.y - paddingPts;
            float textTopInBitmapPx = static_cast<float>(texHeight) - (baselineY + ascent) * scale;
            float textTopWorld = drawYWorld + textTopInBitmapPx / scale;
            float atlasBaseline = origin.y + ascent;
            fprintf(stderr, "[CoreText][tex]   \"%.20s\" origin=(%.3f,%.3f) a=%.4f d=%.4f texH=%d dispH=%.4f pad=%.4f baseCG=%.4f baseWorld=%.4f atlasBase=%.4f topW=%.4f dec=%d shad=%d\n",
                text.c_str(), origin.x, origin.y, ascent, descent, texHeight, displayHeightPts, paddingPts, baselineY,
                origin.y + ascent, atlasBaseline, textTopWorld, (int)hasDecoration, (int)isShadowRender);
        }

        CTLineDraw(line, context);
        if (style.textDecoration & 2) {
            DrawStrikethroughLine(context, paddingPts, baselineY, ascent, lineWidth, style.fontSize);
        }
        CFRelease(line);
    }

    CGColorSpaceRelease(colorSpace);

    // Create Metal texture
    MTLTextureDescriptor* textureDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                                           width:texWidth
                                                                                          height:texHeight
                                                                                       mipmapped:NO];
    textureDesc.usage = MTLTextureUsageShaderRead;

    id<MTLTexture> texture = [device newTextureWithDescriptor:textureDesc];
    if (!texture) {
        // Descriptor exceeded device limits or allocation failed - skip the
        // draw rather than caching/drawing a nil texture.
        CGContextRelease(context);
        return;
    }

    void* bitmapData = CGBitmapContextGetData(context);
    [texture replaceRegion:MTLRegionMake2D(0, 0, texWidth, texHeight)
               mipmapLevel:0
                 withBytes:bitmapData
               bytesPerRow:texWidth * 4];

    CGContextRelease(context);

    // Calculate display size (in points)
    float displayWidth = static_cast<float>(texWidth) / scale;
    float displayHeight = static_cast<float>(texHeight) / scale;

    // Cache the draw-time Y shift so cache hits land at the same Y as the
    // fresh-render path. The shift moves the rendered glyph baseline from
    // the engine's native position (ascent from texture content top, or
    // framesetter's inflated ascent for the wrap path) to the cap-centered
    // target (symPad + capH from layout box top, or (lineHeight + capH)/2
    // when explicit). Truncation gets the single-line shift — its texture
    // is sized to natural ascent+descent and the shift positions it inside
    // the cap-centered layout box.
    float cssNatural = static_cast<float>(ascent + descent);
    float cachedHalfLeadingY;
    if (needsWrapping) {
        cachedHalfLeadingY = GetWrapHalfLeadingOffset(style, cssNatural);
        // Natural-mode wrap: actual-first-baseline shift (see the
        // single-color Draw and NaturalBaselineTarget).
        if (!style.capTrim && style.lineHeight <= 0.0f && wrapFirstBaseline > 0.0f) {
            cachedHalfLeadingY = NaturalBaselineTarget(font, style.fontSize) - wrapFirstBaseline;
        }
    } else {
        cachedHalfLeadingY = GetHalfLeadingOffset(style, static_cast<float>(ascent));
    }

    // The cache takes over the reference.
    CachedTexture cached;
    cached.texture = (__bridge_retained void*)texture;
    cached.displayWidth = displayWidth;
    cached.displayHeight = displayHeight;
    cached.paddingPts = paddingPts;
    cached.halfLeadingY = cachedHalfLeadingY;
    StoreTexture(cacheKey, cached);

    // Draw the text
    float drawX = origin.x - paddingPts;
    float drawY = origin.y - paddingPts + cachedHalfLeadingY;
    Rect textRect(drawX, drawY, displayWidth, displayHeight);
    renderer.DrawTexturedQuad(textRect, (__bridge void*)texture, style.color);
}

void CoreTextEngine::Draw(IRenderer& renderer, const std::string& text, const TextStyle& style,
                           const std::vector<TextSegment>& segments, const Point& origin, float maxWidth) {
    if (text.empty() || segments.empty()) return;

    float roundedMaxWidth = std::round(maxWidth);

    // Build cache key with segment color + font hashes
    TextureCacheKey cacheKey{text, style.fontFamily, style.fontSize, style.weight, style.fontStyle, roundedMaxWidth, style.numberOfLines, style.overflow, style.letterSpacing, style.lineHeight, style.textDecoration, HashColor(style.color), style.textAlign, style.capTrim, {}};
    // Fixed-width: 6 entries per segment (byte length, color, weight, the
    // fontSize's exact bits, fontStyle, decoration): everything the build
    // below reads from a segment. The length places the segment's range: two
    // lists with the same text and overrides but a moved boundary drew one
    // texture (#1337). fontSize was keyed x100 as an integer, so sizes within
    // a hundredth of a point shared one too.
    // Line-through by glyph run: each segment's own (its colour, its span),
    // the style's included, so a struck run takes its segment's colour.
    bool strikeByRun = false;
    for (const auto& seg : segments) {
        uint32_t sizeBits = 0;
        if (seg.hasFontSize) std::memcpy(&sizeBits, &seg.fontSize, sizeof sizeBits);
        cacheKey.segmentColorHashes.push_back(static_cast<uint32_t>(seg.text.size()));
        cacheKey.segmentColorHashes.push_back(HashColor(seg.color));
        cacheKey.segmentColorHashes.push_back(seg.hasFontWeight ? static_cast<uint32_t>(seg.fontWeight) : 0);
        cacheKey.segmentColorHashes.push_back(seg.hasFontSize ? sizeBits : 0);
        cacheKey.segmentColorHashes.push_back(seg.hasFontStyle ? static_cast<uint32_t>(seg.fontStyle) : 0);
        cacheKey.segmentColorHashes.push_back(seg.hasTextDecoration ? 0x100u | seg.textDecoration : 0);
        if (seg.hasTextDecoration ? (seg.textDecoration & 2) : (style.textDecoration & 2)) strikeByRun = true;
    }

    if (const CachedTexture* hit = FindTexture(cacheKey)) {
        const CachedTexture& cached = *hit;
        float drawX = origin.x - cached.paddingPts;
        float drawY = origin.y - cached.paddingPts + cached.halfLeadingY;
        Rect textRect(drawX, drawY, cached.displayWidth, cached.displayHeight);
        // White tint — colors are baked into the texture
        renderer.DrawTexturedQuad(textRect, cached.texture, Color::White());
        return;
    }

    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return;

    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;

    NSString* string = NSStringFromUTF8(text);
    if (!string || string.length == 0) return;

    // Create mutable attributed string with per-segment colors
    NSMutableDictionary* baseAttrs = [NSMutableDictionary dictionaryWithDictionary:@{
        (NSString*)kCTFontAttributeName: (__bridge id)font
    }];
    if (style.letterSpacing != 0.0f) {
        baseAttrs[(NSString*)kCTKernAttributeName] = @(style.letterSpacing);
    }
    if (style.textDecoration & 1) {
        baseAttrs[(NSString*)kCTUnderlineStyleAttributeName] = @(kCTUnderlineStyleSingle);
    }
    CTParagraphStyleRef paragraphStyle = CreateParagraphStyle(style.lineHeight, style.textAlign);
    if (paragraphStyle) {
        baseAttrs[(NSString*)kCTParagraphStyleAttributeName] = (__bridge id)paragraphStyle;
        CFRelease(paragraphStyle);
    }
    NSMutableAttributedString* attrString = [[NSMutableAttributedString alloc] initWithString:string
                                                                                  attributes:baseAttrs];

    // Apply per-segment attributes (color, font weight/size/style overrides)
    NSUInteger nsOffset = 0;
    for (const auto& seg : segments) {
        if (seg.text.empty()) continue;
        NSString* segNS = NSStringFromUTF8(seg.text);
        NSUInteger segLen = segNS ? segNS.length : 0;
        if (segLen == 0) continue;
        NSRange segRange = NSMakeRange(nsOffset, segLen);

        // Per-segment color
        CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
        CGFloat components[] = {(CGFloat)seg.color.r, (CGFloat)seg.color.g, (CGFloat)seg.color.b, (CGFloat)seg.color.a};
        CGColorRef cgColor = CGColorCreate(cs, components);
        CGColorSpaceRelease(cs);

        [attrString addAttribute:(NSString*)kCTForegroundColorAttributeName
                           value:(__bridge id)cgColor
                           range:segRange];
        CGColorRelease(cgColor);

        // Per-segment underline / line-through over the style's
        const uint8_t decoration = seg.hasTextDecoration ? seg.textDecoration : style.textDecoration;
        if (seg.hasTextDecoration) {
            if (decoration & 1) {
                [attrString addAttribute:(NSString*)kCTUnderlineStyleAttributeName value:@(kCTUnderlineStyleSingle) range:segRange];
            } else {
                [attrString removeAttribute:(NSString*)kCTUnderlineStyleAttributeName range:segRange];
            }
        }
        if (decoration & 2) {
            [attrString addAttribute:kMagerieStrikeAttribute value:@YES range:segRange];
        }

        // Per-segment font override (weight, size, style)
        if (seg.hasFontWeight || seg.hasFontSize || seg.hasFontStyle) {
            TextStyle segStyle = style;
            if (seg.hasFontWeight) segStyle.weight = seg.fontWeight;
            if (seg.hasFontSize) segStyle.fontSize = seg.fontSize;
            if (seg.hasFontStyle) segStyle.fontStyle = seg.fontStyle;
            CTFontRef segFont = (CTFontRef)GetFont(segStyle);
            if (segFont) {
                [attrString addAttribute:(NSString*)kCTFontAttributeName
                                   value:(__bridge id)segFont
                                   range:segRange];
            }
        }

        nsOffset += segLen;
    }

    // Render at 2x * contentScale for Retina + zoom compensation
    CGFloat scale = 2.0 * _contentScale;
    const int pixelPadding = static_cast<int>(std::ceil(2.0 * _contentScale));
    float paddingPts = static_cast<float>(pixelPadding) / scale;

    int texWidth, texHeight;
    CGContextRef context = nullptr;
    CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
    CGBitmapInfo bitmapInfo = kCGBitmapByteOrderDefault | kCGImageAlphaPremultipliedLast;

    CTLineRef measureLine = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attrString);
    CGFloat ascent, descent, leading;
    double lineWidth = CTLineGetTypographicBounds(measureLine, &ascent, &descent, &leading);

    bool hasNewlines = text.find('\n') != std::string::npos;
    // Route non-left aligned text through the framesetter even when it fits on
    // one line — see the single-color Draw for the rationale.
    bool needsAlignment = (style.textAlign != TextAlign::Left) && (maxWidth > 0);
    bool needsWrapping = (maxWidth > 0 && lineWidth > maxWidth) || hasNewlines || needsAlignment;
    float frameMaxWidth = maxWidth > 0 ? maxWidth : (hasNewlines ? 10000.0f : 0.0f);

    // See the single-color Draw: actual first baseline for the natural-mode
    // blit shift.
    float wrapFirstBaseline = -1.0f;

    if (needsWrapping) {
        CFRelease(measureLine);

        CTFramesetterRef framesetter = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)attrString);
        CGSize constraints = CGSizeMake(frameMaxWidth, CGFLOAT_MAX);
        CGSize suggestedSize = CTFramesetterSuggestFrameSizeWithConstraints(framesetter, CFRangeMake(0, 0), nullptr, constraints, nullptr);

        // Full-width raster for aligned text so center/right lines aren't clipped.
        float rasterWidthPts = static_cast<float>(suggestedSize.width);
        if (style.textAlign != TextAlign::Left && maxWidth > 0 && frameMaxWidth > rasterWidthPts) {
            rasterWidthPts = frameMaxWidth;
        }
        texWidth = static_cast<int>(std::ceil(rasterWidthPts * scale)) + (pixelPadding * 2);
        texHeight = static_cast<int>(std::ceil(suggestedSize.height * scale)) + (pixelPadding * 2);

        // Clamp to Metal's max 2D texture dimension (16384 on every
        // Metal-capable Mac). The full-box-width raster for aligned text can
        // exceed it at high zoom (rasterScale up to 16x), and an oversized
        // descriptor returns nil: cropping the raster degrades gracefully.
        constexpr int kMaxTextureDim = 16384;
        texWidth = std::min(texWidth, kMaxTextureDim);
        texHeight = std::min(texHeight, kMaxTextureDim);

        if (texWidth <= 0 || texHeight <= 0) {
            CFRelease(framesetter);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        context = CGBitmapContextCreate(nullptr, texWidth, texHeight, 8, texWidth * 4, colorSpace, bitmapInfo);
        if (!context) {
            CFRelease(framesetter);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        CGContextClearRect(context, CGRectMake(0, 0, texWidth, texHeight));
        CGContextScaleCTM(context, scale, scale);
        CGContextSetTextMatrix(context, CGAffineTransformIdentity);

        CGMutablePathRef path = CGPathCreateMutable();
        CGRect textBounds = CGRectMake(0, 0, frameMaxWidth, suggestedSize.height);
        CGPathAddRect(path, nullptr, textBounds);

        CTFrameRef frame = CTFramesetterCreateFrame(framesetter, CFRangeMake(0, 0), path, nullptr);
        CFArrayRef lines = CTFrameGetLines(frame);
        CFIndex lineCount = CFArrayGetCount(lines);

        std::vector<CGPoint> origins(lineCount);
        CTFrameGetLineOrigins(frame, CFRangeMake(0, 0), origins.data());
        if (lineCount > 0) {
            wrapFirstBaseline = static_cast<float>(suggestedSize.height - origins[0].y);
        }

        // Shift baselines up by ceil() slack so the first line's text top sits
        // on the bitmap's top padding (see the non-segmented branch above).
        CGFloat displayHeightPts = static_cast<CGFloat>(texHeight) / scale;
        CGFloat topSlack = displayHeightPts - 2 * paddingPts - suggestedSize.height;

        for (CFIndex i = 0; i < lineCount; i++) {
            CTLineRef line = (CTLineRef)CFArrayGetValueAtIndex(lines, i);
            CGFloat x = paddingPts + origins[i].x;
            CGFloat y = paddingPts + origins[i].y + topSlack;
            CGContextSetTextPosition(context, x, y);
            CTLineDraw(line, context);

            if (strikeByRun) {
                CGFloat lineAsc, lineDes, lineLead;
                CTLineGetTypographicBounds(line, &lineAsc, &lineDes, &lineLead);
                DrawSegmentStrikes(context, line, x, y, lineAsc, style.fontSize);
            }
        }

        CFRelease(frame);
        CGPathRelease(path);
        CFRelease(framesetter);
    } else {
        // Single-line
        CTLineRef line = measureLine;

        // Mirror the half-leading offset from the non-segmented single-line
        // branch — see the long comment there for rationale. Without this,
        // syntax-highlighted single-line code (which always takes the
        // segmented path) renders higher than the same text rendered
        // through the framesetter once a second line appears.
        float halfLeadingY = GetHalfLeadingOffset(style, static_cast<float>(ascent));
        Point adjOrigin = origin;
        adjOrigin.y += halfLeadingY;

        // Try glyph atlas path for single-line text (#489): per-run colors
        // from the attributed string let the atlas render segmented text, so
        // pills / per-range colors share the plain path's raster (no more
        // texture-path AA weight sitting ~1px lower next to atlas labels).
        // Translucent segment colors stay on the texture path — overlapping
        // glyph pad quads double-blend, the same reason the plain path skips
        // shadow renders (alpha < 0.99).
        bool hasDecoration = (style.textDecoration != 0);
        bool allSegmentsOpaque = true;
        for (const auto& seg : segments) {
            if (seg.color.a < 0.99f) allSegmentsOpaque = false;
            if (seg.hasTextDecoration && seg.textDecoration != 0) hasDecoration = true;
        }
        if (!hasDecoration && allSegmentsOpaque && _glyphAtlas) {
            if (s_debugLogDraw) {
                fprintf(stderr, "[CoreText][atlas+seg] \"%.20s\" origin=(%.3f,%.3f) a=%.4f d=%.4f baseline=%.4f\n",
                    text.c_str(), adjOrigin.x, adjOrigin.y, ascent, descent, adjOrigin.y + ascent);
            }
            if (DrawViaGlyphAtlas(renderer, (void*)line, adjOrigin, style.color, /*honorRunColors=*/true)) {
                CFRelease(line);
                CGColorSpaceRelease(colorSpace);
                return;
            }
        }

        texWidth = static_cast<int>(std::ceil(lineWidth * scale)) + (pixelPadding * 2);
        texHeight = static_cast<int>(std::ceil((ascent + descent) * scale)) + (pixelPadding * 2);

        if (texWidth <= 0 || texHeight <= 0) {
            CFRelease(line);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        context = CGBitmapContextCreate(nullptr, texWidth, texHeight, 8, texWidth * 4, colorSpace, bitmapInfo);
        if (!context) {
            CFRelease(line);
            CGColorSpaceRelease(colorSpace);
            return;
        }

        CGContextClearRect(context, CGRectMake(0, 0, texWidth, texHeight));
        CGContextScaleCTM(context, scale, scale);
        CGContextSetTextMatrix(context, CGAffineTransformIdentity);
        // Top-anchored baseline (see single-line branch above for rationale).
        CGFloat displayHeightPts = static_cast<CGFloat>(texHeight) / scale;
        CGFloat baselineY = displayHeightPts - paddingPts - ascent;
        CGContextSetTextPosition(context, paddingPts, baselineY);

        CTLineDraw(line, context);
        if (strikeByRun) {
            DrawSegmentStrikes(context, line, paddingPts, baselineY, ascent, style.fontSize);
        }
        CFRelease(line);
    }

    CGColorSpaceRelease(colorSpace);

    MTLTextureDescriptor* textureDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                                           width:texWidth
                                                                                          height:texHeight
                                                                                       mipmapped:NO];
    textureDesc.usage = MTLTextureUsageShaderRead;

    id<MTLTexture> texture = [device newTextureWithDescriptor:textureDesc];
    if (!texture) {
        // Descriptor exceeded device limits or allocation failed - skip the
        // draw rather than caching/drawing a nil texture.
        CGContextRelease(context);
        return;
    }

    void* bitmapData = CGBitmapContextGetData(context);
    [texture replaceRegion:MTLRegionMake2D(0, 0, texWidth, texHeight)
               mipmapLevel:0
                 withBytes:bitmapData
               bytesPerRow:texWidth * 4];

    CGContextRelease(context);

    float displayWidth = static_cast<float>(texWidth) / scale;
    float displayHeight = static_cast<float>(texHeight) / scale;

    // Single-line and wrap each get a draw-time shift so the rendered glyph
    // baseline lands at the cap-centered target. See GetHalfLeadingOffset /
    // GetWrapHalfLeadingOffset for the formulas (cap-centered, replaces CSS
    // half-leading per the text-cap-mass-centering refactor).
    float cssNatural = static_cast<float>(ascent + descent);
    float cachedHalfLeadingY = needsWrapping
        ? GetWrapHalfLeadingOffset(style, cssNatural)
        : GetHalfLeadingOffset(style, static_cast<float>(ascent));
    // Natural-mode wrap: use the frame's ACTUAL first baseline, not the
    // assumed ascent — CoreText places the font's leading above the first
    // line in natural layout, and the assumption drew wrapped blocks a
    // leading lower than the single-line path (see NaturalBaselineTarget).
    if (needsWrapping && !style.capTrim && style.lineHeight <= 0.0f && wrapFirstBaseline > 0.0f) {
        cachedHalfLeadingY = NaturalBaselineTarget(font, style.fontSize) - wrapFirstBaseline;
    }

    // The cache takes over the reference.
    CachedTexture cached;
    cached.texture = (__bridge_retained void*)texture;
    cached.displayWidth = displayWidth;
    cached.displayHeight = displayHeight;
    cached.paddingPts = paddingPts;
    cached.halfLeadingY = cachedHalfLeadingY;
    StoreTexture(cacheKey, cached);

    float drawX = origin.x - paddingPts;
    float drawY = origin.y - paddingPts + cachedHalfLeadingY;
    if (s_debugLogDraw) {
        fprintf(stderr, "[CoreText][texcache] \"%.20s\" origin=(%.3f,%.3f) drawY=%.4f halfLead=%.4f pad=%.4f dispH=%.4f scale=%.3f\n",
            text.c_str(), origin.x, origin.y, drawY, cachedHalfLeadingY, paddingPts, displayHeight, scale);
    }
    Rect textRect(drawX, drawY, displayWidth, displayHeight);
    // White tint — colors are baked into texture
    renderer.DrawTexturedQuad(textRect, (__bridge void*)texture, Color::White());
}

// Helper: create attributed string for the geometry-query paths. Includes
// letterSpacing, lineHeight AND textAlign so hit-testing / line-info /
// index-offset geometry matches what Draw renders — omitting alignment here
// made selection rects and click mapping assume left alignment while Draw
// centered/right-aligned the glyphs.
static NSAttributedString* CreateAttrString(CTFontRef font, const std::string& text,
                                            float letterSpacing = 0.0f, float lineHeight = 0.0f,
                                            TextAlign align = TextAlign::Left) {
    NSString* string = NSStringFromUTF8(text);
    if (!string || string.length == 0) return nil;
    NSMutableDictionary* attributes = [NSMutableDictionary dictionaryWithDictionary:@{
        (NSString*)kCTFontAttributeName: (__bridge id)font
    }];
    if (letterSpacing != 0.0f) {
        attributes[(NSString*)kCTKernAttributeName] = @(letterSpacing);
    }
    CTParagraphStyleRef paragraphStyle = CreateParagraphStyle(lineHeight, align);
    if (paragraphStyle) {
        attributes[(NSString*)kCTParagraphStyleAttributeName] = (__bridge id)paragraphStyle;
        CFRelease(paragraphStyle);
    }
    return [[NSAttributedString alloc] initWithString:string attributes:attributes];
}

// Helper: convert NSString character index to UTF-8 byte offset
static size_t NSIndexToUTF8Offset(NSString* nsString, CFIndex nsIndex, const std::string& utf8) {
    if (nsIndex <= 0) return 0;
    if (nsIndex >= (CFIndex)nsString.length) return utf8.size();
    // Get the substring up to nsIndex, then measure its UTF-8 length
    NSString* sub = [nsString substringToIndex:nsIndex];
    return [sub lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
}

// Helper: convert UTF-8 byte offset to NSString character index
static CFIndex UTF8OffsetToNSIndex(NSString* nsString, const std::string& utf8, size_t byteOffset) {
    if (byteOffset == 0) return 0;
    if (byteOffset >= utf8.size()) return nsString.length;
    std::string sub = utf8.substr(0, byteOffset);
    NSString* nsSub = NSStringFromUTF8(sub);
    return nsSub ? (CFIndex)nsSub.length : 0;
}

namespace {
// Shared layout construction for the geometry-query paths (HitTest,
// GetLineInfo, GetOffsetForIndex): one prologue, so alignment and the
// natural-mode shift cannot drift between them. The routing rules mirror the Draw
// path: single-line CTLine unless the text overflows maxWidth, contains
// newlines, or is non-left aligned (alignment positions lines inside
// maxWidth, which only the frame does). frameMaxWidth uses the constraint
// width, not suggestedSize.width: the suggested width can come back
// slightly under the true minimum and change wrap points vs. rendering.
// If you change a routing rule here, check Draw's needsWrapping too.
struct QueryFrame {
    NSAttributedString* attrString = nil;
    NSString* nsString = nil;
    bool multiLine = false;

    // Single-line (multiLine == false)
    CTLineRef singleLine = nullptr;
    CGFloat ascent = 0, descent = 0, leading = 0;
    double singleLineWidth = 0.0;

    // Frame (multiLine == true)
    CTFramesetterRef framesetter = nullptr;
    CGPathRef path = nullptr;
    CTFrameRef frame = nullptr;
    CFArrayRef lines = nullptr;  // owned by frame
    CFIndex lineCount = 0;
    std::vector<CGPoint> origins;
    float totalHeight = 0.0f;

    QueryFrame() = default;
    QueryFrame(const QueryFrame&) = delete;
    QueryFrame& operator=(const QueryFrame&) = delete;
    ~QueryFrame() {
        if (singleLine) CFRelease(singleLine);
        if (frame) CFRelease(frame);
        if (path) CGPathRelease(path);
        if (framesetter) CFRelease(framesetter);
    }
};
}  // namespace

static bool BuildQueryFrame(CTFontRef font, const std::string& text, const TextStyle& style,
                            float maxWidth, QueryFrame& qf) {
    qf.attrString = CreateAttrString(font, text, style.letterSpacing, style.lineHeight, style.textAlign);
    if (!qf.attrString) return false;
    qf.nsString = [qf.attrString string];

    qf.singleLine = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)qf.attrString);
    qf.singleLineWidth = CTLineGetTypographicBounds(qf.singleLine, &qf.ascent, &qf.descent, &qf.leading);

    bool hasNewlines = text.find('\n') != std::string::npos;
    bool needsAlignment = (style.textAlign != TextAlign::Left) && (maxWidth > 0);
    qf.multiLine = (maxWidth > 0 && qf.singleLineWidth > maxWidth) || hasNewlines || needsAlignment;
    if (!qf.multiLine) return true;

    qf.framesetter = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)qf.attrString);
    float frameMaxWidth = maxWidth > 0 ? maxWidth : (hasNewlines ? 10000.0f : 0.0f);
    CGSize constraints = CGSizeMake(frameMaxWidth, CGFLOAT_MAX);
    CGSize suggestedSize = CTFramesetterSuggestFrameSizeWithConstraints(
        qf.framesetter, CFRangeMake(0, 0), nullptr, constraints, nullptr);

    CGMutablePathRef path = CGPathCreateMutable();
    CGPathAddRect(path, nullptr, CGRectMake(0, 0, frameMaxWidth, suggestedSize.height));
    qf.path = path;
    qf.frame = CTFramesetterCreateFrame(qf.framesetter, CFRangeMake(0, 0), path, nullptr);
    qf.lines = CTFrameGetLines(qf.frame);
    qf.lineCount = CFArrayGetCount(qf.lines);
    qf.origins.resize(static_cast<size_t>(qf.lineCount));
    if (qf.lineCount > 0) {
        CTFrameGetLineOrigins(qf.frame, CFRangeMake(0, 0), qf.origins.data());
    }
    qf.totalHeight = static_cast<float>(suggestedSize.height);
    return true;
}

TextHitResult CoreTextEngine::HitTest(const std::string& text, const TextStyle& style,
                                       float maxWidth, float x, float y) {
    TextHitResult result;
    if (text.empty()) return result;

    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return result;

    QueryFrame qf;
    if (!BuildQueryFrame(font, text, style, maxWidth, qf)) return result;

    if (!qf.multiLine) {
        CFIndex idx = CTLineGetStringIndexForPosition(qf.singleLine, CGPointMake(x, 0));
        if (idx == kCFNotFound) idx = 0;
        result.charIndex = NSIndexToUTF8Offset(qf.nsString, idx, text);
        return result;
    }

    // Slot parity with GetLineInfo: in natural mode (no capTrim, no explicit
    // lineHeight) GetLineInfo bakes the cap-centered shift into its reported
    // line origins, so incoming box-local y must be matched against the same
    // shifted slots. Without this, clicks near line boundaries land on the
    // neighboring line for fonts where descent > ascent - capHeight.
    float boxShift = 0.0f;
    if (!style.capTrim && style.lineHeight <= 0.0f && qf.lineCount > 0) {
        float actualFirstBaseline = qf.totalHeight - static_cast<float>(qf.origins[0].y);
        boxShift = NaturalBaselineTarget(font, style.fontSize) - actualFirstBaseline;
    }

    // Find which line the y coordinate falls in.
    // For gaps between lines, assign to the line above (natural for top-down drag)
    CFIndex targetLine = qf.lineCount - 1;  // default to last line
    for (CFIndex i = 0; i < qf.lineCount; i++) {
        CTLineRef line = (CTLineRef)CFArrayGetValueAtIndex(qf.lines, i);
        CGFloat lineAscent, lineDescent, lineLeading;
        CTLineGetTypographicBounds(line, &lineAscent, &lineDescent, &lineLeading);
        float lineTopY = qf.totalHeight - static_cast<float>(qf.origins[i].y) - static_cast<float>(lineAscent) + boxShift;
        float lineBottomY = lineTopY + static_cast<float>(lineAscent + lineDescent);

        if (y < lineTopY) {
            // Above this line — snap to previous line (or first line)
            targetLine = (i > 0) ? i - 1 : 0;
            break;
        }
        if (y < lineBottomY) {
            targetLine = i;
            break;
        }
    }

    CTLineRef line = (CTLineRef)CFArrayGetValueAtIndex(qf.lines, targetLine);
    CFIndex idx = CTLineGetStringIndexForPosition(line, CGPointMake(x - qf.origins[targetLine].x, 0));
    if (idx == kCFNotFound) idx = 0;
    result.charIndex = NSIndexToUTF8Offset(qf.nsString, idx, text);
    return result;
}

float CoreTextEngine::GetOffsetForIndex(const std::string& text, const TextStyle& style,
                                         float maxWidth, size_t charIndex) {
    if (text.empty()) return 0.0f;

    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return 0.0f;

    QueryFrame qf;
    if (!BuildQueryFrame(font, text, style, maxWidth, qf)) return 0.0f;

    CFIndex nsIndex = UTF8OffsetToNSIndex(qf.nsString, text, charIndex);

    if (!qf.multiLine) {
        return static_cast<float>(CTLineGetOffsetForStringIndex(qf.singleLine, nsIndex, nullptr));
    }

    // Multi-line: find which line contains this index. The returned offset is
    // box-absolute: the line's frame x origin plus the intra-line offset, so
    // center/right-aligned lines report where the glyphs actually sit
    // (origin.x is 0 for left-aligned text — no change there).
    for (CFIndex i = 0; i < qf.lineCount; i++) {
        CTLineRef line = (CTLineRef)CFArrayGetValueAtIndex(qf.lines, i);
        CFRange lineRange = CTLineGetStringRange(line);
        if (nsIndex >= lineRange.location && nsIndex <= lineRange.location + lineRange.length) {
            return static_cast<float>(qf.origins[i].x)
                 + static_cast<float>(CTLineGetOffsetForStringIndex(line, nsIndex, nullptr));
        }
    }
    return 0.0f;
}

std::vector<LineInfo> CoreTextEngine::GetLineInfo(const std::string& text, const TextStyle& style,
                                                   float maxWidth) {
    std::vector<LineInfo> result;
    if (text.empty()) return result;

    CTFontRef font = (CTFontRef)GetFont(style);
    if (!font) return result;

    QueryFrame qf;
    if (!BuildQueryFrame(font, text, style, maxWidth, qf)) return result;
    NSString* nsString = qf.nsString;
    CGFloat ascent = qf.ascent, descent = qf.descent;

    if (!qf.multiLine) {
        // Single line. When paragraph minLineHeight inflates the slot above
        // the natural ascent+descent, report the lineHeight slot height so
        // active-line highlights and gutter geometry stay in sync with what
        // the framesetter reports for a single line of the same text — and
        // with the half-leading offset Draw applies to single-line glyphs.
        LineInfo info;
        info.startIndex = 0;
        info.endIndex = text.size();
        info.originY = 0.0f;
        float natural = static_cast<float>(ascent + descent);
        info.height = (style.lineHeight > natural) ? style.lineHeight : natural;
        result.push_back(info);
        return result;
    }

    // Multi-line
    for (CFIndex i = 0; i < qf.lineCount; i++) {
        CTLineRef line = (CTLineRef)CFArrayGetValueAtIndex(qf.lines, i);
        CFRange lineRange = CTLineGetStringRange(line);

        CGFloat lineAscent, lineDescent, lineLeading;
        CTLineGetTypographicBounds(line, &lineAscent, &lineDescent, &lineLeading);

        size_t lineStartUTF8 = NSIndexToUTF8Offset(nsString, lineRange.location, text);
        size_t lineEndUTF8 = NSIndexToUTF8Offset(nsString, lineRange.location + lineRange.length, text);
        float lineOriginX = static_cast<float>(qf.origins[i].x);
        float lineOriginY = static_cast<float>(qf.totalHeight - qf.origins[i].y - lineAscent);
        float lineH = static_cast<float>(lineAscent + lineDescent);

        // CoreText may merge consecutive newlines into one CTLine (e.g., "\n\n").
        // Split such lines so each newline gets its own visual line entry,
        // enabling correct cursor navigation for empty lines. Synthetic lines
        // advance by the explicit lineHeight when one is set — the real frame
        // lines are spaced at the paragraph line height, and advancing the
        // split rows at the merged line's natural bounds would drift the rows
        // below every empty line.
        float splitStride;
        if (style.lineHeight > 0.0f) {
            splitStride = (style.lineHeight > lineH) ? style.lineHeight : lineH;
        } else {
            // Natural mode: rows advance by ascent+descent+leading; the
            // reported line bounds exclude the leading, so stepping by lineH
            // parked synthetic empty rows one leading above the real rows.
            splitStride = lineH + GetWrapLeading((void*)font);
        }
        size_t subStart = lineStartUTF8;
        float subY = lineOriginY;
        for (size_t pos = lineStartUTF8; pos < lineEndUTF8; pos++) {
            if (text[pos] == '\n' && pos + 1 < lineEndUTF8) {
                // Emit line up to and including this newline
                LineInfo info;
                info.startIndex = subStart;
                info.endIndex = pos + 1;
                info.originX = lineOriginX;
                info.originY = subY;
                info.height = lineH;
                result.push_back(info);
                subStart = pos + 1;
                subY += splitStride;
            }
        }
        // Emit the remaining segment (or the whole line if no internal newlines)
        LineInfo info;
        info.startIndex = subStart;
        info.endIndex = lineEndUTF8;
        info.originX = lineOriginX;
        info.originY = subY;
        info.height = lineH;
        result.push_back(info);
    }

    // Box-local shift: framesetter line origins are in the layout's internal
    // coords. Under cap-centered geometry the engine internally shifts the
    // rendered texture by GetWrapHalfLeadingOffset so the first baseline
    // lands at the cap-centered target — consumers using
    // `drawOrigin.y + line.originY` as a box-local slot top would otherwise
    // miss this shift and place their bg / selection slots above the actual
    // line content. We bake the shift in here for natural mode so slots
    // align with the rendered descenders. Explicit lineHeight and capTrim
    // keep originY at layout-internal coords so slots tile from box top.
    if (!style.capTrim && style.lineHeight <= 0.0f && qf.lineCount > 0) {
        // Shift derived from the frame's ACTUAL first baseline (ascent +
        // leading in natural mode), matching the Draw wrap path's blit shift
        // exactly — see NaturalBaselineTarget. Also keeps the line-info
        // content total at or below Measure's box (box bottom = last
        // baseline + symPad >= last baseline + descent), so a fitting
        // multiline input can't accumulate phantom scroll.
        float actualFirstBaseline = qf.totalHeight - static_cast<float>(qf.origins[0].y);
        float shift = NaturalBaselineTarget(font, style.fontSize) - actualFirstBaseline;
        if (shift != 0.0f) {
            for (auto& info : result) {
                info.originY += shift;
            }
        }
    }
    return result;
}

float CoreTextEngine::GetDefaultFontSize() {
    return 14.0f * _fontScaleFactor;
}

float CoreTextEngine::GetFontScaleFactor() {
    return _fontScaleFactor;
}

void CoreTextEngine::RefreshFontScale() {
    // Read the OS text size category from NSUserDefaults.
    // [NSFont systemFontSize] and preferredFont(forTextStyle:) don't reflect this setting.
    // The key UIPreferredContentSizeCategoryName in NSGlobalDomain stores the user's choice.
    float newScale = 1.0f;
    NSString* category = [[NSUserDefaults standardUserDefaults]
        stringForKey:@"UIPreferredContentSizeCategoryName"];

    if (category) {
        // Map content size category to scale factor (L = default = 1.0)
        // Values: UICTContentSizeCategoryXS, S, M, L, XL, XXL, XXXL,
        //         AccessibilityM, AccessibilityL, AccessibilityXL, AccessibilityXXL, AccessibilityXXXL
        NSDictionary* scaleMap = @{
            @"UICTContentSizeCategoryXS":                @0.82f,
            @"UICTContentSizeCategoryS":                 @0.88f,
            @"UICTContentSizeCategoryM":                 @0.94f,
            @"UICTContentSizeCategoryL":                 @1.0f,
            @"UICTContentSizeCategoryXL":                @1.12f,
            @"UICTContentSizeCategoryXXL":               @1.24f,
            @"UICTContentSizeCategoryXXXL":              @1.35f,
            @"UICTContentSizeCategoryAccessibilityM":    @1.65f,
            @"UICTContentSizeCategoryAccessibilityL":    @1.94f,
            @"UICTContentSizeCategoryAccessibilityXL":   @2.35f,
            @"UICTContentSizeCategoryAccessibilityXXL":  @2.76f,
            @"UICTContentSizeCategoryAccessibilityXXXL": @3.12f,
        };
        NSNumber* scale = scaleMap[category];
        if (scale) {
            newScale = [scale floatValue];
        }
    }

    if (std::abs(newScale - _fontScaleFactor) > 0.001f) {
        _fontScaleFactor = newScale;
        // The font sizes changed.
        ClearTextures();
        // Clear metric cache — cached TextMetrics are keyed on the old fontSize
        // values callers were passing before the scale change; they are not
        // wrong but would go stale and waste cache space.
        _measureLruList.clear();
        _measureLruMap.clear();
        // Clear font cache since sizes are baked into fonts
        for (auto& pair : _fontCache) {
            if (pair.second) {
                CFRelease((CTFontRef)pair.second);
            }
        }
        _fontCache.clear();
        _wrapLeadingCache.clear();  // keyed by the released CTFontRef pointers
        ClearAtlasLineCache();  // shaped with the old fonts

        // Clear glyph atlas since font sizes changed
        if (_glyphAtlas) _glyphAtlas->Clear();
    }
}

bool CoreTextEngine::GetGlyphAtlasStats(GlyphAtlasStats& out) {
    if (!_glyphAtlas) return false;
    out.glyphCount = _glyphAtlas->GetGlyphCount();
    out.pageCount = _glyphAtlas->GetPageCount();
    out.evictionCount = _glyphAtlas->GetEvictionCount();
    return true;
}

bool CoreTextEngine::DebugConfigureGlyphAtlas(int pageSize, int maxPages) {
    if (!_glyphAtlas) return false;
    _glyphAtlas->DebugConfigure(pageSize, maxPages);
    return true;
}

// Grid-exact monospace drawing (#561): every cluster (one vterm cell) is
// pinned to origin.x + startCell*cellWidth, with intra-cluster glyph offsets
// (combining marks) preserved relative to the cluster's shaped position. A
// plain Draw advances at the font's NATURAL pitch, which drifts off the grid
// for fallback-font clusters (CJK, symbols) - red-lined by the mixed-width
// pin in terminal-p1.
void CoreTextEngine::DrawMonospaceCells(IRenderer& renderer, const std::string& text,
                                        const uint16_t* clusterByteLens,
                                        const uint8_t* clusterCellWidths,
                                        size_t clusterCount, const TextStyle& style,
                                        const Point& origin, float cellWidth) {
    if (text.empty() || clusterCount == 0) return;

    // Cluster tables: grid start cell, UTF-16 start (CoreText string indices
    // are UTF-16 code units; count them straight off the UTF-8 bytes).
    std::vector<int> clusterStartCell(clusterCount);
    std::vector<CFIndex> clusterUtf16Start(clusterCount + 1);
    {
        int cellCursor = 0;
        CFIndex u16 = 0;
        size_t byte = 0;
        for (size_t i = 0; i < clusterCount; i++) {
            clusterStartCell[i] = cellCursor;
            clusterUtf16Start[i] = u16;
            cellCursor += clusterCellWidths[i];
            size_t end = std::min(byte + clusterByteLens[i], text.size());
            while (byte < end) {
                unsigned char b = (unsigned char)text[byte];
                size_t len = b < 0x80 ? 1 : (b & 0xE0) == 0xC0 ? 2 : (b & 0xF0) == 0xE0 ? 3 : 4;
                u16 += (len == 4) ? 2 : 1;
                byte += len;
            }
        }
        clusterUtf16Start[clusterCount] = u16;
    }

    // Correct-but-slower fallback: one Draw per non-blank cluster at its
    // exact column. Used for shadow/decorated styles, color (emoji) content,
    // and when the atlas/renderer isn't available. Terminal rows with those
    // are rare; ordinary rows take the atlas path below.
    auto perClusterFallback = [&]() {
        size_t byte = 0;
        for (size_t i = 0; i < clusterCount; i++) {
            size_t len = std::min((size_t)clusterByteLens[i], text.size() - byte);
            std::string cluster = text.substr(byte, len);
            byte += len;
            if (cluster.empty() || cluster == " ") continue;
            Draw(renderer, cluster, style,
                 Point(origin.x + clusterStartCell[i] * cellWidth, origin.y), 0.0f);
        }
    };

    MetalRenderer* metalRenderer = dynamic_cast<MetalRenderer*>(&renderer);
    bool isShadowRender = (style.color.a < 0.99f);
    if (!_glyphAtlas || !metalRenderer || isShadowRender || style.textDecoration != 0) {
        perClusterFallback();
        return;
    }

    CTFontRef font = (CTFontRef)GetFont(style);
    NSString* nsText = [[NSString alloc] initWithBytes:text.data()
                                                 length:text.size()
                                               encoding:NSUTF8StringEncoding];
    if (!font || !nsText) {
        perClusterFallback();
        return;
    }

    NSAttributedString* attrString = [[NSAttributedString alloc]
        initWithString:nsText
            attributes:@{ (NSString*)kCTFontAttributeName: (__bridge id)font }];
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attrString);
    if (!line) {
        perClusterFallback();
        return;
    }

    CGFloat ascent, descent, leading;
    CTLineGetTypographicBounds(line, &ascent, &descent, &leading);

    CFArrayRef runs = CTLineGetGlyphRuns(line);
    CFIndex runCount = CFArrayGetCount(runs);

    // Color-glyph (emoji) pre-scan BEFORE emitting quads (the #561 M1 rule).
    for (CFIndex r = 0; r < runCount; r++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, r);
        CFDictionaryRef attrs = CTRunGetAttributes(run);
        CTFontRef runFont = (CTFontRef)CFDictionaryGetValue(attrs, kCTFontAttributeName);
        if (runFont && (CTFontGetSymbolicTraits(runFont) & kCTFontTraitColorGlyphs)) {
            CFRelease(line);
            perClusterFallback();
            return;
        }
    }

    // Same vertical model as the Draw->atlas path: half-leading placement,
    // baseline snapped to the device grid.
    float halfLeadingY = GetHalfLeadingOffset(style, (float)ascent);
    float baselineWorldY = origin.y + halfLeadingY + (float)ascent;
    float snappedBaselineY = _contentScale > 0.0f
        ? std::round(baselineWorldY * _contentScale) / _contentScale
        : baselineWorldY;
    float rasterScale = 2.0f * _contentScale;  // matches GlyphAtlas construction
    float pageW = (float)_glyphAtlas->GetPageWidth();
    float pageH = (float)_glyphAtlas->GetPageHeight();

    auto clusterOf = [&](CFIndex utf16Idx) -> size_t {
        // Find i with clusterUtf16Start[i] <= idx < clusterUtf16Start[i+1].
        size_t lo = 0, hi = clusterCount;
        while (lo + 1 < hi) {
            size_t mid = (lo + hi) / 2;
            if (clusterUtf16Start[mid] <= utf16Idx) lo = mid;
            else hi = mid;
        }
        return lo;
    };

    // Pass 1: each cluster's NATURAL shaped X = min glyph x in the cluster.
    std::vector<float> clusterNaturalX(clusterCount, -1.0f);
    std::vector<CGGlyph> glyphScratch;
    std::vector<CGPoint> posScratch;
    std::vector<CFIndex> idxScratch;
    for (CFIndex r = 0; r < runCount; r++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, r);
        CFIndex glyphCount = CTRunGetGlyphCount(run);
        if (glyphCount == 0) continue;
        posScratch.resize(glyphCount);
        idxScratch.resize(glyphCount);
        CTRunGetPositions(run, CFRangeMake(0, 0), posScratch.data());
        CTRunGetStringIndices(run, CFRangeMake(0, 0), idxScratch.data());
        for (CFIndex g = 0; g < glyphCount; g++) {
            size_t c = clusterOf(idxScratch[g]);
            float x = (float)posScratch[g].x;
            if (clusterNaturalX[c] < 0.0f || x < clusterNaturalX[c]) clusterNaturalX[c] = x;
        }
    }

    // Pass 2: emit atlas quads at forced pen positions.
    for (CFIndex r = 0; r < runCount; r++) {
        CTRunRef run = (CTRunRef)CFArrayGetValueAtIndex(runs, r);
        CFIndex glyphCount = CTRunGetGlyphCount(run);
        if (glyphCount == 0) continue;
        CFDictionaryRef attrs = CTRunGetAttributes(run);
        CTFontRef runFont = (CTFontRef)CFDictionaryGetValue(attrs, kCTFontAttributeName);
        glyphScratch.resize(glyphCount);
        posScratch.resize(glyphCount);
        idxScratch.resize(glyphCount);
        CTRunGetGlyphs(run, CFRangeMake(0, 0), glyphScratch.data());
        CTRunGetPositions(run, CFRangeMake(0, 0), posScratch.data());
        CTRunGetStringIndices(run, CFRangeMake(0, 0), idxScratch.data());
        for (CFIndex g = 0; g < glyphCount; g++) {
            CGGlyph glyphID = glyphScratch[g];
            if (glyphID == 0) continue;
            const PackedGlyph* packed = _glyphAtlas->GetGlyph(glyphID, (void*)runFont);
            if (!packed || packed->atlasW == 0) continue;

            size_t c = clusterOf(idxScratch[g]);
            float intraCluster = (float)posScratch[g].x -
                                 (clusterNaturalX[c] >= 0.0f ? clusterNaturalX[c] : 0.0f);
            float penX = origin.x + clusterStartCell[c] * cellWidth + intraCluster;
            float penY = snappedBaselineY + (float)posScratch[g].y;

            Rect screenRect(penX + packed->bearingX, penY + packed->bearingY,
                            (float)packed->atlasW / rasterScale,
                            (float)packed->atlasH / rasterScale);
            float u0 = (float)packed->atlasX / pageW;
            float v0 = (float)packed->atlasY / pageH;
            float u1 = (float)(packed->atlasX + packed->atlasW) / pageW;
            float v1 = (float)(packed->atlasY + packed->atlasH) / pageH;
            metalRenderer->AddTexturedQuadUV(screenRect, u0, v0, u1, v1,
                                             _glyphAtlas->GetPageTexture(packed->pageIndex),
                                             style.color, false);
        }
    }

    CFRelease(line);
}

} // namespace magerie
