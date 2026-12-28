#pragma once

// The built-layout cache (#1321): the Windows twin of CoreTextEngine's
// shaped-line cache (#1116). Both DirectWriteEngine::Draw overloads built a
// fresh IDWriteTextLayout for every run on every frame (UTF-16 conversion,
// CreateTextLayout, spacing and alignment, then shaping at draw), about a
// quarter of a text-heavy board's walk at equal clock. A run drawn again with
// the same key draws the SAME layout object, so its pixels cannot differ from
// a fresh build.
//
// The key holds every input the build reads: the text, the style fields
// CreateTextLayout and the Set* calls consume (family, size, weight and style
// through the format; numberOfLines and overflow for trimming; letterSpacing
// and monospaceCellWidth; lineHeight; textDecoration; textAlign), maxWidth,
// and for the segmented overload each segment's byte length and font
// overrides. What the build does NOT read stays out: color and opacity
// (applied per draw, through the renderer's brush or the entry's segment
// brushes recolored each draw), the origin, capTrim and the content scale
// (draw-time shift only). The font scale reaches the layout through the
// format, so the engine clears this cache with the format cache.
// js/tests/text-line-cache.test.tsx changes each field in turn.

#include "renderer/ITextEngine.h"

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <dwrite.h>
#include <d2d1_1.h>  // ID2D1DeviceContext, ID2D1SolidColorBrush (segment brushes)
#include <wrl/client.h>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

struct CachedTextLayout {
    Microsoft::WRL::ComPtr<IDWriteTextLayout> layout;
    DWRITE_TEXT_METRICS metrics = {};
    // Segmented layouts only: the brush set as each segment's drawing effect
    // (index into the segments), recolored to the draw's segment color and
    // opacity before every draw. Brushes belong to a device context; an entry
    // built on another context is not served (Find) and is rebuilt.
    ID2D1DeviceContext* brushContext = nullptr;
    std::vector<std::pair<size_t, Microsoft::WRL::ComPtr<ID2D1SolidColorBrush>>> segmentBrushes;
    size_t bytes = 0;  // an estimate, counted against the budget
};

class DirectWriteLayoutCache {
public:
    struct SegmentKey {
        size_t bytes = 0;
        bool hasFontWeight = false;
        FontWeight fontWeight = FontWeight::Regular;
        bool hasFontSize = false;
        float fontSize = 0.0f;
        bool hasFontStyle = false;
        FontStyle fontStyle = FontStyle::Normal;
        bool hasTextDecoration = false;
        uint8_t textDecoration = 0;

        bool operator==(const SegmentKey& o) const {
            return bytes == o.bytes &&
                   hasFontWeight == o.hasFontWeight && fontWeight == o.fontWeight &&
                   hasFontSize == o.hasFontSize && fontSize == o.fontSize &&
                   hasFontStyle == o.hasFontStyle && fontStyle == o.fontStyle &&
                   hasTextDecoration == o.hasTextDecoration && textDecoration == o.textDecoration;
        }
    };

    struct Key {
        bool segmented = false;
        std::string text;
        std::string fontFamily;
        float fontSize = 0.0f;
        FontWeight weight = FontWeight::Regular;
        FontStyle fontStyle = FontStyle::Normal;
        int numberOfLines = 0;
        TextOverflowMode overflow = TextOverflowMode::Clip;
        float letterSpacing = 0.0f;
        float monospaceCellWidth = 0.0f;
        float lineHeight = 0.0f;
        uint8_t textDecoration = 0;
        TextAlign textAlign = TextAlign::Left;
        float maxWidth = 0.0f;
        std::vector<SegmentKey> segments;

        bool operator==(const Key& o) const {
            return segmented == o.segmented && text == o.text && fontFamily == o.fontFamily &&
                   fontSize == o.fontSize && weight == o.weight && fontStyle == o.fontStyle &&
                   numberOfLines == o.numberOfLines && overflow == o.overflow &&
                   letterSpacing == o.letterSpacing && monospaceCellWidth == o.monospaceCellWidth &&
                   lineHeight == o.lineHeight && textDecoration == o.textDecoration &&
                   textAlign == o.textAlign && maxWidth == o.maxWidth && segments == o.segments;
        }
    };

    // The Mac line cache's budget. An entry over an eighth of it (a long
    // document) is drawn uncached rather than flushing every other run.
    static constexpr size_t kBudgetBytes = 4u << 20;

    // Reads MAGERIE_NO_TEXT_LAYOUT_CACHE=1 (build every draw, as before the
    // cache): for a byte-exact on/off comparison.
    DirectWriteLayoutCache();
    ~DirectWriteLayoutCache();
    DirectWriteLayoutCache(const DirectWriteLayoutCache&) = delete;
    DirectWriteLayoutCache& operator=(const DirectWriteLayoutCache&) = delete;

    // Exactly the fields the build reads; `segments` null for a plain run.
    static Key MakeKey(const std::string& text, const TextStyle& style, float maxWidth,
                       const std::vector<TextSegment>* segments);
    // A deliberate overestimate of a built layout's own memory.
    static size_t EstimateBytes(size_t utf16Units);

    // The entry for `key`, moved to the front and counted as a hit; null on a
    // miss, or when the entry's brushes belong to another context than
    // `brushContext` (segmented draws pass theirs).
    const CachedTextLayout* Find(const Key& key, ID2D1DeviceContext* brushContext = nullptr);
    // Counts a build and keeps `entry` under `key`, evicting from the back to
    // stay inside the budget. Null when it is not kept (cache off, or too big):
    // the caller draws its own copy.
    const CachedTextLayout* Store(Key&& key, const CachedTextLayout& entry);
    void Clear();  // counters keep counting
    void GetStats(ITextEngine::TextLineCacheStats& out) const;

private:
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
