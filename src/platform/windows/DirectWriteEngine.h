#pragma once

#include "renderer/ITextEngine.h"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <dwrite.h>
#include <dwrite_1.h>  // IDWriteTextLayout1::SetCharacterSpacing (Win8+).
#include <dwrite_2.h>  // IDWriteFontFace2::IsColorFont (colour-glyph guard).
#include <wrl/client.h>
#include "platform/windows/DirectWriteLayoutCache.h"
#include <unordered_map>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace magerie {

class D2DRenderer;

class DirectWriteEngine : public ITextEngine {
    ComPtr<IDWriteFactory> _factory;
    D2DRenderer* _renderer = nullptr;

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
        size_t operator()(const FontKey& key) const {
            size_t h1 = std::hash<std::string>{}(key.family);
            size_t h2 = std::hash<float>{}(key.size);
            size_t h3 = std::hash<int>{}(static_cast<int>(key.weight));
            size_t h4 = std::hash<int>{}(static_cast<int>(key.fontStyle));
            return h1 ^ (h2 << 1) ^ (h3 << 2) ^ (h4 << 3);
        }
    };

    std::unordered_map<FontKey, ComPtr<IDWriteTextFormat>, FontKeyHash> _formatCache;

    // Font-metrics cache (#561 W3). GetFontMetrics walked the DirectWrite font
    // collection (GetFontCollection -> GetFontFamily -> GetFirstMatchingFont ->
    // GetMetrics) on EVERY call, and it is called from Measure, both Draw
    // overloads, GetSingleLineHalfLeadingOffset and RenderToTexture - so a
    // text-heavy frame paid the walk hundreds of times for a handful of
    // distinct styles. The result is a pure function of the FontKey tuple
    // (the same tuple that keys the format cache), so one entry per tuple is
    // exact. Cleared alongside the format cache in RefreshFontScale.
    //
    // The walk resolves the family by NAME (#562). It used to read family
    // index 0 of the system collection, so every family returned identical
    // metrics; the cache was already keyed on the full tuple, so fixing the
    // lookup needed no cache change.
    std::unordered_map<FontKey, FontMetrics, FontKeyHash> _fontMetricsCache;

    // Measure LRU (#561 W2) - a direct port of CoreTextEngine::_measureLruList
    // /_measureLruMap (src/platform/apple/shared/CoreTextEngine.h). Measure is
    // called many times per element per frame (the Yoga measure callback,
    // capTrim geometry, substring measures for selection offsets) and each call
    // built a fresh IDWriteTextLayout via CreateTextLayout. Keyed on exactly the
    // fields that affect width/height - color, decoration and overflow only
    // affect rendering, so they stay out of the key.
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
    std::unordered_map<MeasureCacheKey, std::list<std::pair<MeasureCacheKey, TextMetrics>>::iterator,
                       MeasureCacheKeyHash> _measureLruMap;
    static constexpr size_t MAX_MEASURE_CACHE_SIZE = 1024;

    // Built layouts, drawn again while their key holds (#1321).
    DirectWriteLayoutCache _layoutCache;
    bool BuildPlainLayout(const std::string& text, const TextStyle& style, float maxWidth,
                          IDWriteTextFormat* format, CachedTextLayout& out);
    bool BuildSegmentedLayout(const std::string& text, const TextStyle& style,
                              const std::vector<TextSegment>& segments, float maxWidth,
                              IDWriteTextFormat* format, CachedTextLayout& out);

    float _fontScaleFactor = 1.0f;
    float _contentScale = 1.0f;
    // The Text size percent RefreshFontScale uses instead of the registry
    // (0: read the registry). See SetTextScaleOverride.
    int _textScaleOverridePercent = 0;

    // Cached system font family list. Enumeration via the DirectWrite system
    // font collection is slow and the list is effectively static, so we build
    // it lazily once. Mirrors CoreTextEngine's cache.
    std::vector<std::string> _systemFontFamilies;
    bool _systemFontsCached = false;

    IDWriteTextFormat* GetTextFormat(const TextStyle& style);

    // Resolve a CSS-style family chain ("Segoe Fluent Icons, monospace") to the
    // one family DirectWrite will actually use: first candidate that exists in
    // the system collection, with the generic aliases mapped, falling back to
    // Segoe UI. Shared by GetTextFormat (which builds the format from it) and
    // GetFontMetrics (which must read metrics from the SAME family - see #562).
    const std::wstring& ResolveFamilyName(const std::string& families);
    std::unordered_map<std::string, std::wstring> _resolvedFamilyCache;

public:
    DirectWriteEngine();
    ~DirectWriteEngine() override;

    bool Initialize(D2DRenderer* renderer);
    void Shutdown();

    // ITextEngine interface
    TextMetrics Measure(const std::string& text, const TextStyle& style, float maxWidth) override;
    FontMetrics GetFontMetrics(const TextStyle& style) override;
    float GetSingleLineHalfLeadingOffset(const TextStyle& style) override;
    void Draw(IRenderer& renderer, const std::string& text, const TextStyle& style, const Point& origin, float maxWidth) override;
    void Draw(IRenderer& renderer, const std::string& text, const TextStyle& style,
              const std::vector<TextSegment>& segments, const Point& origin, float maxWidth) override;
    float GetDefaultFontSize() override;
    float GetFontScaleFactor() override;
    void RefreshFontScale() override;
    // Windows Settings > Accessibility > Text size, as a percent (100-225).
    // 100 when the value is absent or unreadable.
    static int ReadSystemTextScalePercent();
    // Test mode and development builds only (#889, WinMain): the percent the
    // next RefreshFontScale uses instead of the registry, so a person's Text
    // size never skews a test run's measurements, and a test or a developer
    // can raise it without touching the registry. 0 goes back to the
    // registry. Does not refresh by itself: the caller sends WM_SETTINGCHANGE
    // (or calls RefreshFontScale).
    void SetTextScaleOverride(int percent) { _textScaleOverridePercent = percent; }
    bool RegisterFont(const std::string& filePath) override;
    std::vector<std::string> GetAvailableSystemFonts() override;

    TextHitResult HitTest(const std::string& text, const TextStyle& style,
                          float maxWidth, float x, float y) override;
    float GetOffsetForIndex(const std::string& text, const TextStyle& style,
                            float maxWidth, size_t charIndex) override;
    std::vector<LineInfo> GetLineInfo(const std::string& text, const TextStyle& style,
                                      float maxWidth) override;

    void SetContentScale(float scale) override { _contentScale = std::max(1.0f, std::min(scale, 8.0f)); }
    float GetContentScale() const override { return _contentScale; }

    // #561: grid-exact cell positioning. DirectWrite twin of
    // CoreTextEngine::DrawMonospaceCells.
    // The built-layout cache's counters, and a test-only clear (the
    // ITextEngine hooks the Mac's shaped-line cache answers, #1116).
    bool GetTextLineCacheStats(TextLineCacheStats& out) override;
    void DebugClearTextLineCache() override { _layoutCache.Clear(); }

    void DrawMonospaceCells(IRenderer& renderer, const std::string& text,
                            const uint16_t* clusterByteLens,
                            const uint8_t* clusterCellWidths,
                            size_t clusterCount,
                            const TextStyle& style, const Point& origin,
                            float cellWidth) override;

    // #419 Text node: rasterize text into a standalone RGBA image texture
    // (transparent background, premultiplied alpha, style.color baked in).
    // DirectWrite twin of CoreTextEngine::RenderToTexture.
    RenderedTextTexture RenderToTexture(const std::string& text, const TextStyle& style,
                                        float maxWidth, int padding) override;
};

} // namespace magerie
