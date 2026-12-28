#include "platform/windows/DirectWriteEngine.h"
#include "os/WinString.h"
#include "platform/windows/D2DRenderer.h"
#include "elements/TextElement.h"
#include <algorithm>
#include <cmath>

#pragma comment(lib, "dwrite.lib")
#pragma comment(lib, "advapi32.lib")  // RegGetValueW (Text size, #889)

namespace magerie {

namespace {

// Cap-mass-centered layout box geometry. Both engines (CoreText + DirectWrite)
// size the text box symmetrically around the cap visual centre so that flex-
// centered text lands at the box centre regardless of font. The CSS spec's
// half-leading rule produces font-dependent asymmetry (Segoe UI's cap is near
// the top of the ascent zone, so CSS half-leading leaves a fat descent gap
// below and a thin gap above), which is the bug we are fixing here.
//
// symPad is the outer padding above the first cap-line AND below the last
// baseline. Taking max(ascent-capHeight, descent) ensures we don't clip
// diacritics above the cap or descenders below the baseline.
float SymPadFor(const FontMetrics& fm, float capH) {
    float aboveCap = std::max(0.0f, fm.ascent - capH);
    float belowBase = std::max(0.0f, fm.descent);
    return std::max(aboveCap, belowBase);
}

// Defensive capHeight: some fonts (icon glyphs, symbol fonts) report capHeight=0.
// Fall back to a fontSize-proportional default so the math doesn't degenerate.
float SafeCapHeight(const FontMetrics& fm, float fontSize) {
    return (fm.capHeight > 0.0f) ? fm.capHeight : fontSize * 0.7f;
}

// Box height for a cap-centered layout. lineCount must be >= 1.
// natural = baseline-to-baseline distance for a "natural"-spaced line (no
// explicit lineHeight); we use ascent+descent (no lineGap) to match CoreText's
// CTLine measurement convention and keep Mac/Windows parity.
float CapCenteredBoxHeight(const TextStyle& style, const FontMetrics& fm,
                            float capH, int lineCount) {
    if (lineCount < 1) lineCount = 1;
    if (style.lineHeight > 0.0f) {
        return style.lineHeight * static_cast<float>(lineCount);
    }
    float symPad = SymPadFor(fm, capH);
    float naturalLineDist = fm.ascent + fm.descent;
    return capH + 2.0f * symPad + static_cast<float>(lineCount - 1) * naturalLineDist;
}

// Cap-line offset from box top (single-line). For capTrim:true the box is
// cap-trimmed so the cap-line sits at the box top (offset 0) - unless an
// explicit lineHeight grows the box past capHeight, in which case the cap
// mass centres in the lineHeight slot (mirrors CoreTextEngine; ui-audit TB4:
// the old unconditional 0 top-anchored glyphs in lineHeight-sized capTrim
// boxes). Otherwise returns symPad (natural) or (lineHeight - capHeight) / 2
// (explicit).
float CapLineOffsetFor(const TextStyle& style, const FontMetrics& fm, float capH) {
    if (style.capTrim) {
        if (style.lineHeight > capH) {
            return (style.lineHeight - capH) * 0.5f;
        }
        return 0.0f;
    }
    if (style.lineHeight > 0.0f) {
        return std::max(0.0f, (style.lineHeight - capH) * 0.5f);
    }
    return SymPadFor(fm, capH);
}

// Y delta to add to the layout draw origin so the FIRST baseline of the
// rendered text lands at the cap-centered target. The same formula handles
// single-line and multi-line: only the inter-line stride differs (controlled
// by SetLineSpacing on the layout, not by this shift).
float DrawOriginShiftFor(const TextStyle& style, const FontMetrics& fm, float capH) {
    if (fm.ascent <= 0.0f) return 0.0f;
    float baselineNative = (style.lineHeight > 0.0f)
        ? style.lineHeight * 0.8f
        : fm.ascent;
    float baselineTarget = CapLineOffsetFor(style, fm, capH) + capH;
    return baselineTarget - baselineNative;
}

// Extra Y delta that lands the FIRST rendered baseline on the device-pixel
// grid (mirror of CoreTextEngine's atlas baseline snap). Flex-centering of
// grid-rounded text boxes leaves each text with a position-dependent
// sub-pixel phase: at 1x a 10px cap-trim box and a 21px trim-none box
// centred on one row sit 0.5px apart (odd/even parity), reading as a 1px
// baseline split. Snapping makes near-equal unrounded baselines coincide.
// Windows ui-audit verification 2026-07-24: tb5c plainDrift was 1 and the
// gallery label-vs-pill baseline was -1 without this.
static float BaselineSnapDelta(float originY, const TextStyle& style,
                               const FontMetrics& fm, float capH, float scale) {
    if (scale <= 0.0f) return 0.0f;
    float baselineWorld = originY + CapLineOffsetFor(style, fm, capH) + capH;
    return std::round(baselineWorld * scale) / scale - baselineWorld;
}

// Character spacing for a laid-out run: CSS letter-spacing plus, for terminal
// grids, a hard per-cluster pitch.
//
// letterSpacing splits half-leading/half-trailing (the CSS model).
// monospaceCellWidth instead goes through SetCharacterSpacing's
// minimumAdvanceWidth, which pads a cluster's advance up to the cell so glyph
// N lands on column N * cellWidth exactly. It can only WIDEN a narrow
// cluster, never narrow a wide one, so a fallback glyph broader than the cell
// still overhangs; pinning those needs a glyph-level draw with an explicit
// advances array (DrawGlyphRun), which this engine has no entry point for.
void ApplyCharacterSpacing(IDWriteTextLayout* layout, const TextStyle& style, size_t len) {
    if (!layout) return;
    const bool wantsLetterSpacing = style.letterSpacing != 0.0f;
    const bool wantsCellPitch = style.monospaceCellWidth > 0.0f;
    if (!wantsLetterSpacing && !wantsCellPitch) return;

    ComPtr<IDWriteTextLayout1> layout1;
    if (FAILED(layout->QueryInterface(IID_PPV_ARGS(layout1.GetAddressOf()))) || !layout1) return;

    DWRITE_TEXT_RANGE allRange = { 0, static_cast<UINT32>(len) };
    const float half = style.letterSpacing / 2.0f;
    layout1->SetCharacterSpacing(wantsLetterSpacing ? half : 0.0f,
                                 wantsLetterSpacing ? half : 0.0f,
                                 wantsCellPitch ? style.monospaceCellWidth : 0.0f,
                                 allRange);
}

// First-to-last baseline distance for a laid-out block, read back from the
// layout's own line metrics (mirrors CoreText's CTFrameGetLineOrigins probe in
// CoreTextEngine::Measure). Under the UNIFORM line spacing the engine sets,
// this equals (lineCount - 1) * stride, but deriving it from the actual metrics
// keeps the cap-trim reservation correct if the spacing model ever changes and
// avoids re-deriving the stride here. Returns 0 for a single line.
float BaselineSpanFromLayout(IDWriteTextLayout* layout) {
    if (!layout) return 0.0f;
    UINT32 needed = 0;
    HRESULT hr = layout->GetLineMetrics(nullptr, 0, &needed);
    if ((FAILED(hr) && hr != E_NOT_SUFFICIENT_BUFFER) || needed < 2) return 0.0f;
    std::vector<DWRITE_LINE_METRICS> lm(needed);
    UINT32 actual = 0;
    if (FAILED(layout->GetLineMetrics(lm.data(), needed, &actual)) || actual < 2) return 0.0f;
    // baseline[i+1] - baseline[i] == line i's advance (its DWRITE height under
    // uniform spacing); the first-to-last baseline span is the sum of the first
    // (actual - 1) advances.
    float span = 0.0f;
    for (UINT32 i = 0; i + 1 < actual; ++i) span += lm[i].height;
    return span;
}

} // namespace

DirectWriteEngine::DirectWriteEngine() {
    RefreshFontScale();
}

DirectWriteEngine::~DirectWriteEngine() {
    Shutdown();
}

bool DirectWriteEngine::Initialize(D2DRenderer* renderer) {
    _renderer = renderer;

    HRESULT hr = DWriteCreateFactory(
        DWRITE_FACTORY_TYPE_SHARED,
        __uuidof(IDWriteFactory),
        reinterpret_cast<IUnknown**>(_factory.GetAddressOf())
    );

    return SUCCEEDED(hr);
}

void DirectWriteEngine::Shutdown() {
    _layoutCache.Clear();
    _formatCache.clear();
    _resolvedFamilyCache.clear();
    _fontMetricsCache.clear();
    _measureLruList.clear();
    _measureLruMap.clear();
    _factory.Reset();
    _renderer = nullptr;
}

// Resolve a CSS-style family chain to the single family DirectWrite will use.
// Split out of GetTextFormat for #562: GetFontMetrics needs the SAME answer,
// and re-deriving it there (or reading an arbitrary collection index, which is
// what it used to do) desynchronises the metrics from the glyphs being drawn.
const std::wstring& DirectWriteEngine::ResolveFamilyName(const std::string& families) {
    auto cachedName = _resolvedFamilyCache.find(families);
    if (cachedName != _resolvedFamilyCache.end()) return cachedName->second;

    // Parse comma-separated font family list (CSS-style fallback chain),
    // mirroring CoreTextEngine::GetFont so font stacks like
    // "Segoe Fluent Icons, Segoe MDL2 Assets, Cascadia Mono, monospace" work
    // the same on both platforms. Without parsing, DirectWrite's
    // CreateTextFormat would treat the whole string as one literal family
    // name, fail to find it, and silently substitute Segoe UI — which
    // doesn't have the icon-font PUA glyphs the caller asked for.
    ComPtr<IDWriteFontCollection> sysFonts;
    _factory->GetSystemFontCollection(sysFonts.GetAddressOf(), FALSE);

    std::wstring fontFamily;
    size_t pos = 0;
    while (fontFamily.empty() && pos < families.size()) {
        size_t comma = families.find(',', pos);
        std::string candidate = (comma == std::string::npos)
            ? families.substr(pos)
            : families.substr(pos, comma - pos);
        pos = (comma == std::string::npos) ? families.size() : comma + 1;

        // Trim whitespace
        size_t startTrim = candidate.find_first_not_of(" \t");
        size_t endTrim   = candidate.find_last_not_of(" \t");
        if (startTrim == std::string::npos) continue;
        candidate = candidate.substr(startTrim, endTrim - startTrim + 1);

        // Map CSS generic families and Mac defaults to Windows equivalents.
        if (candidate == "monospace" || candidate == "ui-monospace") candidate = "Consolas";
        else if (candidate == "sans-serif" || candidate == "system-ui" || candidate == "-apple-system") candidate = "Segoe UI";
        else if (candidate == "serif") candidate = "Times New Roman";
        else if (candidate == "SF Pro" || candidate == "SF Pro Display") candidate = "Segoe UI";

        std::wstring wcandidate = os::Utf8ToWide(candidate.c_str());

        // DirectWrite returns S_OK for unknown family names and silently
        // substitutes Segoe UI, so we have to verify existence up front
        // rather than letting CreateTextFormat tell us via failure.
        if (sysFonts) {
            UINT32 index = 0;
            BOOL exists = FALSE;
            HRESULT findHr = sysFonts->FindFamilyName(wcandidate.c_str(), &index, &exists);
            if (SUCCEEDED(findHr) && exists) {
                fontFamily = wcandidate;
            }
        } else {
            // No system collection — accept the first candidate and let
            // DirectWrite's own fallback handle it.
            fontFamily = wcandidate;
        }
    }

    if (fontFamily.empty()) {
        fontFamily = L"Segoe UI";
    }

    return _resolvedFamilyCache.emplace(families, std::move(fontFamily)).first->second;
}

IDWriteTextFormat* DirectWriteEngine::GetTextFormat(const TextStyle& style) {
    FontKey key{style.fontFamily, style.fontSize, style.weight, style.fontStyle};

    auto it = _formatCache.find(key);
    if (it != _formatCache.end()) {
        return it->second.Get();
    }

    DWRITE_FONT_STYLE dwFontStyle = (style.fontStyle == FontStyle::Italic)
        ? DWRITE_FONT_STYLE_ITALIC
        : DWRITE_FONT_STYLE_NORMAL;

    const std::wstring& fontFamily = ResolveFamilyName(style.fontFamily);

    ComPtr<IDWriteTextFormat> format;
    HRESULT hr = _factory->CreateTextFormat(
        fontFamily.c_str(),
        nullptr,
        static_cast<DWRITE_FONT_WEIGHT>(static_cast<int>(style.weight)),
        dwFontStyle,
        DWRITE_FONT_STRETCH_NORMAL,
        style.fontSize,
        L"en-us",
        format.GetAddressOf()
    );

    if (SUCCEEDED(hr)) {
        format->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_LEADING);
        format->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_NEAR);

        // Line height (if specified in style, applied per-layout below since format is cached)
        _formatCache[key] = format;
        return format.Get();
    }

    return nullptr;
}

TextMetrics DirectWriteEngine::Measure(const std::string& text, const TextStyle& style, float maxWidth) {
    TextMetrics metrics;

    if (text.empty()) {
        return metrics;
    }

    // Measure LRU lookup (#561 W2). The key covers every field that affects
    // width/height (font, size, constraints, spacing); color, decoration and
    // overflow only affect rendering, so they stay out of it.
    MeasureCacheKey measureKey{
        text, style.fontFamily, style.fontSize, style.weight, style.fontStyle,
        maxWidth, style.letterSpacing, style.lineHeight, style.capTrim
    };
    auto mit = _measureLruMap.find(measureKey);
    if (mit != _measureLruMap.end()) {
        // LRU hit - promote to front
        _measureLruList.splice(_measureLruList.begin(), _measureLruList, mit->second);
        return mit->second->second;
    }

    IDWriteTextFormat* format = GetTextFormat(style);
    if (!format) {
        return metrics;
    }

    std::wstring wtext = os::Utf8ToWide(text.c_str());

    ComPtr<IDWriteTextLayout> layout;
    HRESULT hr = _factory->CreateTextLayout(
        wtext.c_str(),
        static_cast<UINT32>(wtext.length()),
        format,
        maxWidth > 0 ? maxWidth : 10000.0f,
        10000.0f,
        layout.GetAddressOf()
    );

    if (SUCCEEDED(hr)) {
        ApplyCharacterSpacing(layout.Get(), style, wtext.length());
        // Cap-mass-centered box geometry. The layout-box top to first cap-line
        // distance equals the bottom-baseline to box-bottom distance, so the
        // visual cap centre always coincides with the box centre. See the
        // namespace-level helpers above for the why.
        FontMetrics fm = GetFontMetrics(style);
        float capH = SafeCapHeight(fm, style.fontSize);

        // Line spacing — set BEFORE GetMetrics so tm.lineCount reflects the
        // intended layout. Explicit lineHeight → UNIFORM(lh, lh*0.8). Natural →
        // UNIFORM(ascent+descent, ascent) so the per-line stride is exactly
        // ascent+descent (matches CoreText's CTLine convention — no lineGap).
        if (style.lineHeight > 0.0f) {
            layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, style.lineHeight, style.lineHeight * 0.8f);
        } else {
            float naturalStride = fm.ascent + fm.descent;
            if (naturalStride > 0.0f) {
                layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, naturalStride, fm.ascent);
            }
        }
        DWRITE_TEXT_METRICS tm;
        layout->GetMetrics(&tm);
        metrics.width = std::ceil(tm.width);

        int lineCount = static_cast<int>(tm.lineCount);
        if (lineCount < 1) lineCount = 1;

        if (style.capTrim) {
            if (style.lineHeight > capH) {
                // Explicit lineHeight above capHeight: box = N * lineHeight,
                // matching the single-line capTrim rule so both stay on one
                // rhythm (over-reserves slightly, never spills).
                metrics.height = style.lineHeight * static_cast<float>(lineCount);
            } else {
                // Natural cap-trim (or sub-cap explicit lineHeight): the first
                // line trims to capHeight, but the layout advances subsequent
                // baselines at the UNIFORM stride set above, so the box must
                // reserve that stride per extra line. The box spans the first
                // line's cap top to the LAST baseline (capHeight + the layout's
                // first-to-last baseline span); the final descender still paints
                // below, matching single-line capTrim semantics.
                //
                // Windows now mirrors CoreText here (#420 finding B). The
                // former guard returned single-line height for natural wraps so
                // width-pinched labels (BrushRangeSlider's min/max values) would
                // not grow when DirectWrite's wider glyphs forced an unexpected
                // wrap; those labels now carry numberOfLines:1 (the Yoga measure
                // sizes them with maxWidth=0, so they never wrap), making the
                // guard unnecessary. Keeping it under-reserved every genuinely
                // wrapped default-<Text> by (N-1)*stride, spilling the extra
                // lines past the Yoga box onto whatever sat below.
                metrics.height = capH + BaselineSpanFromLayout(layout.Get());
            }
            metrics.capTrimOffset = std::max(0.0f, fm.ascent - capH);
        } else {
            // Float-valued box height — matches CoreTextEngine. Ceiling the
            // height to an integer pixel pushed all the rounding slack below
            // the baseline, biasing the cap visual centre ~0.5px above the
            // box centre. Yoga + DirectWrite both handle non-integer heights
            // (subpixel positioning + AA), so leaving the height float keeps
            // cap-centering exact.
            metrics.height = CapCenteredBoxHeight(style, fm, capH, lineCount);
        }
    }

    // Store in the LRU, evicting the oldest entry when full. A failed
    // CreateTextLayout lands here too; caching the zeroed metrics for a style
    // that cannot lay out is harmless and keeps the failure cheap.
    if (_measureLruList.size() >= MAX_MEASURE_CACHE_SIZE) {
        const auto& last = _measureLruList.back();
        _measureLruMap.erase(last.first);
        _measureLruList.pop_back();
    }
    _measureLruList.emplace_front(measureKey, metrics);
    _measureLruMap[measureKey] = _measureLruList.begin();

    return metrics;
}

FontMetrics DirectWriteEngine::GetFontMetrics(const TextStyle& style) {
    FontMetrics out;
    // Cache lookup (#561 W3). Everything below is a pure function of this
    // tuple, and the collection walk it performs is the single most-repeated
    // piece of work in a text-heavy frame (Measure, both Draw overloads,
    // GetSingleLineHalfLeadingOffset and RenderToTexture all call in).
    FontKey metricsKey{style.fontFamily, style.fontSize, style.weight, style.fontStyle};
    auto cached = _fontMetricsCache.find(metricsKey);
    if (cached != _fontMetricsCache.end()) return cached->second;

    IDWriteTextFormat* format = GetTextFormat(style);
    if (!format) return out;
    ComPtr<IDWriteFontCollection> collection;
    format->GetFontCollection(&collection);
    if (!collection) return out;

    // Look the family up BY NAME (#562). CreateTextFormat is called with a
    // null collection, so GetFontCollection hands back the SYSTEM collection -
    // index 0 of it is an arbitrary family (whatever sorts first), unrelated
    // to what the caller asked for. Reading index 0 made every family report
    // identical ascent/descent/capHeight, so the whole cap-centered layout
    // model measured one font while drawing another. Index 0 stays as the
    // last-resort fallback only for the can't-happen case where the name we
    // just built the format from is not in the collection.
    const std::wstring& familyName = ResolveFamilyName(style.fontFamily);
    UINT32 familyIndex = 0;
    BOOL familyExists = FALSE;
    collection->FindFamilyName(familyName.c_str(), &familyIndex, &familyExists);
    if (!familyExists) familyIndex = 0;

    ComPtr<IDWriteFontFamily> family;
    collection->GetFontFamily(familyIndex, &family);
    if (!family) return out;
    ComPtr<IDWriteFont> dwFont;
    family->GetFirstMatchingFont(format->GetFontWeight(), format->GetFontStretch(), format->GetFontStyle(), &dwFont);
    if (!dwFont) return out;
    DWRITE_FONT_METRICS fm;
    dwFont->GetMetrics(&fm);
    if (fm.designUnitsPerEm == 0) return out;
    float scale = style.fontSize / static_cast<float>(fm.designUnitsPerEm);
    out.ascent = fm.ascent * scale;
    out.descent = fm.descent * scale;
    out.capHeight = fm.capHeight * scale;
    out.xHeight = fm.xHeight * scale;
    // Deliberately 0, NOT fm.lineGap * scale: this engine's wrap layouts use
    // SetLineSpacing UNIFORM(ascent + descent), dropping the lineGap to match
    // CoreText's CTLine convention, so the effective per-line advance beyond
    // ascent+descent really is zero here. JS multi-line height math uses
    // ascent + descent + leading and must come out exact per platform.
    out.leading = 0.0f;
    _fontMetricsCache[metricsKey] = out;
    return out;
}

// Cap-line offset from the layout-box top for a single-line render of this
// style. Equals the cap-line position used by the cap-mass-centered layout
// model: symPad (natural) or (lineHeight - capHeight) / 2 (explicit). Zero
// for textBoxTrim:"cap" (cap-line is the box top). Callers placing segment
// backgrounds / underlines / cursors against the cap-line read this value.
float DirectWriteEngine::GetSingleLineHalfLeadingOffset(const TextStyle& style) {
    FontMetrics fm = GetFontMetrics(style);
    float capH = SafeCapHeight(fm, style.fontSize);
    return CapLineOffsetFor(style, fm, capH);
}

bool DirectWriteEngine::GetTextLineCacheStats(TextLineCacheStats& out) {
    _layoutCache.GetStats(out);
    return true;
}

bool DirectWriteEngine::BuildPlainLayout(const std::string& text, const TextStyle& style, float maxWidth,
                                         IDWriteTextFormat* format, CachedTextLayout& out) {
    std::wstring wtext = os::Utf8ToWide(text.c_str());

    ComPtr<IDWriteTextLayout> layout;
    HRESULT hr = _factory->CreateTextLayout(
        wtext.c_str(),
        static_cast<UINT32>(wtext.length()),
        format,
        maxWidth > 0 ? maxWidth : 10000.0f,
        10000.0f,
        layout.GetAddressOf()
    );
    if (FAILED(hr)) return false;

    DWRITE_TEXT_RANGE allRange = {0, static_cast<UINT32>(wtext.length())};

    // Letter spacing: IDWriteTextLayout1 (Win8+) carries SetCharacterSpacing.
    ApplyCharacterSpacing(layout.Get(), style, wtext.length());

    // Cap-centered layout setup: match Measure() so the rendered text
    // lands inside the box we reported. Explicit lineHeight → UNIFORM(lh,
    // lh*0.8). Natural → UNIFORM(ascent+descent, ascent) so per-line
    // stride is ascent+descent (lineGap dropped to match CoreText).
    FontMetrics fmEarly = GetFontMetrics(style);
    if (style.lineHeight > 0.0f) {
        layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, style.lineHeight, style.lineHeight * 0.8f);
    } else {
        float naturalStride = fmEarly.ascent + fmEarly.descent;
        if (naturalStride > 0.0f) {
            layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, naturalStride, fmEarly.ascent);
        }
    }

    // Horizontal alignment within the layout width. The cached
    // IDWriteTextFormat is shared across alignments, so we set this on the
    // per-draw layout (mirrors CoreText's kCTTextAlignment mapping:
    // Left→LEADING, Center→CENTER, Right→TRAILING).
    // Gated on a real maxWidth like CoreText: with the 10000pt fallback
    // layout width, centering would push glyphs ~5000pt off to the right.
    if (maxWidth > 0) {
        if (style.textAlign == TextAlign::Center) {
            layout->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);
        } else if (style.textAlign == TextAlign::Right) {
            layout->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_TRAILING);
        }
    }

    // Text decoration
    if (style.textDecoration & 1) {
        layout->SetUnderline(TRUE, allRange);
    }
    if (style.textDecoration & 2) {
        layout->SetStrikethrough(TRUE, allRange);
    }

    // numberOfLines == 1 must NEVER wrap at draw: the measure path sized
    // the box for a single unwrapped line (TextElement measures with
    // maxWidth = 0), so wrapping here paints extra lines OUTSIDE the
    // layout box - spilled over neighboring dropdown rows in the #435
    // voice list. Mirrors CoreTextEngine::Draw's truncation branch:
    // ellipsis overflow trims with a "..." sign, clip overflow trims hard
    // (trimming only engages when the line actually overflows, so a
    // fitting label renders identically). The segments Draw overload
    // still lacks this branch on both platforms (no segmented
    // single-line consumers today).
    if (style.numberOfLines == 1 && maxWidth > 0) {
        layout->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
        DWRITE_TRIMMING trimming = {};
        trimming.granularity = DWRITE_TRIMMING_GRANULARITY_CHARACTER;
        ComPtr<IDWriteInlineObject> ellipsisSign;
        if (style.overflow == TextOverflowMode::Ellipsis) {
            _factory->CreateEllipsisTrimmingSign(layout.Get(), ellipsisSign.GetAddressOf());
        }
        layout->SetTrimming(&trimming, ellipsisSign.Get());
    }

    // Get actual text metrics for proper sizing
    layout->GetMetrics(&out.metrics);
    out.layout = std::move(layout);
    out.bytes = DirectWriteLayoutCache::EstimateBytes(wtext.length());
    return true;
}

void DirectWriteEngine::Draw(IRenderer& renderer, const std::string& text, const TextStyle& style, const Point& origin, float maxWidth) {
    if (text.empty() || !_renderer) return;

    IDWriteTextFormat* format = GetTextFormat(style);
    if (!format) return;

    DirectWriteLayoutCache::Key key = DirectWriteLayoutCache::MakeKey(text, style, maxWidth, nullptr);
    CachedTextLayout built;
    const CachedTextLayout* entry = _layoutCache.Find(key);
    if (!entry) {
        if (!BuildPlainLayout(text, style, maxWidth, format, built)) return;
        entry = _layoutCache.Store(std::move(key), built);
        if (!entry) entry = &built;
    }

    // Shift the draw origin so the first rendered baseline lands at the
    // cap-centered target (symPad + capHeight from box top for natural;
    // (lineHeight + capHeight)/2 for explicit). DirectWrite's native
    // baseline placement (lineHeight * 0.8 under UNIFORM) is corrected
    // by this single Y delta. Draw-time, so never cached.
    FontMetrics fmEarly = GetFontMetrics(style);
    float capH = SafeCapHeight(fmEarly, style.fontSize);
    float yShift = DrawOriginShiftFor(style, fmEarly, capH)
                 + BaselineSnapDelta(origin.y, style, fmEarly, capH, _contentScale);
    Rect textRect(origin.x, origin.y + yShift, entry->metrics.width, entry->metrics.height);
    _renderer->DrawText(textRect, entry->layout.Get(), style.color);
}

// Rasterize `text` into a standalone RGBA image texture (#419 Text node).
// DirectWrite twin of CoreTextEngine::RenderToTexture: transparent background,
// PREMULTIPLIED alpha, style.color baked into the pixels (an IMAGE SOURCE, not
// composited UI text), 1 px per pt (raw style.fontSize DIPs at 96 DPI - no
// _contentScale / _fontScaleFactor, predictable for an image source), `padding`
// transparent pixels of margin per side. Layout mirrors Draw() (letter spacing,
// uniform line spacing, underline/strikethrough); sizing and alignment mirror
// the CoreText reference: measure tight at LEADING, then align lines within the
// final content width (tight for left; the full wrap width for center/right so
// aligned glyphs do not clip). No cap-centered yShift here - that is a UI-box
// convention; the raster's first baseline sits per the layout's own spacing,
// like CTFrameDraw on Mac.
RenderedTextTexture DirectWriteEngine::RenderToTexture(const std::string& text, const TextStyle& style,
                                                       float maxWidth, int padding) {
    RenderedTextTexture out;
    if (text.empty() || !_renderer || !_factory) return out;
    IDWriteTextFormat* format = GetTextFormat(style);
    if (!format) return out;
    std::wstring wtext = os::Utf8ToWide(text.c_str());
    if (wtext.empty()) return out;

    // maxWidth > 0 wraps; otherwise a generous width keeps it on one line
    // (honouring \n) - same constants as the CoreText reference.
    const bool hasNewlines = text.find('\n') != std::string::npos;
    const float layoutWidth = maxWidth > 0.0f ? maxWidth : (hasNewlines ? 10000.0f : 1000000.0f);

    ComPtr<IDWriteTextLayout> layout;
    HRESULT hr = _factory->CreateTextLayout(wtext.c_str(), static_cast<UINT32>(wtext.length()),
                                            format, layoutWidth, 1000000.0f, layout.GetAddressOf());
    if (FAILED(hr) || !layout) return out;

    DWRITE_TEXT_RANGE allRange = {0, static_cast<UINT32>(wtext.length())};
    ApplyCharacterSpacing(layout.Get(), style, wtext.length());
    // Line spacing matches Draw(): explicit lineHeight -> UNIFORM(lh, lh*0.8);
    // natural -> UNIFORM(ascent+descent, ascent) (lineGap dropped, CoreText
    // convention).
    FontMetrics fm = GetFontMetrics(style);
    if (style.lineHeight > 0.0f) {
        layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, style.lineHeight, style.lineHeight * 0.8f);
    } else if (fm.ascent + fm.descent > 0.0f) {
        layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, fm.ascent + fm.descent, fm.ascent);
    }
    if (style.textDecoration & 1) layout->SetUnderline(TRUE, allRange);
    if (style.textDecoration & 2) layout->SetStrikethrough(TRUE, allRange);

    // Measure tight at the format's default LEADING alignment (alignment does
    // not affect line breaking, so this is safe to do before aligning).
    DWRITE_TEXT_METRICS tm = {};
    if (FAILED(layout->GetMetrics(&tm)) || tm.height <= 0.0f) return out;

    // Center/right alignment positions each line within the full layout width,
    // so the raster must span it or aligned glyphs clip; left stays tight.
    float widthPts = tm.width;
    if (style.textAlign != TextAlign::Left && maxWidth > 0.0f && layoutWidth > widthPts) {
        widthPts = layoutWidth;
    }
    const int pad = std::max(0, padding);
    const float contentW = std::ceil(widthPts);
    const float contentH = std::ceil(tm.height);
    constexpr int kMaxTextureDim = 16384;   // D3D11 max 2D dimension (== Metal's)
    const int texW = std::min(std::max(static_cast<int>(contentW) + pad * 2, 1), kMaxTextureDim);
    const int texH = std::min(std::max(static_cast<int>(contentH) + pad * 2, 1), kMaxTextureDim);

    // Align lines within the CONTENT box (the CoreText frame's path width).
    // ceil() only grows the box, so no re-wrap can occur.
    layout->SetMaxWidth(std::max(1.0f, contentW));
    layout->SetMaxHeight(std::max(1.0f, contentH));
    if (style.textAlign == TextAlign::Center) {
        layout->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);
    } else if (style.textAlign == TextAlign::Right) {
        layout->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_TRAILING);
    }

    void* texture = _renderer->RenderTextLayoutToTexture(layout.Get(), texW, texH, style.color,
                                                         static_cast<float>(pad), static_cast<float>(pad));
    if (!texture) return out;
    out.texture = texture;
    out.width = texW;
    out.height = texH;
    return out;
}

float DirectWriteEngine::GetDefaultFontSize() {
    return 14.0f * _fontScaleFactor;
}

float DirectWriteEngine::GetFontScaleFactor() {
    return _fontScaleFactor;
}

void DirectWriteEngine::RefreshFontScale() {
    // _fontScaleFactor is the accessibility text-size preference (the Mac
    // `UIPreferredContentSizeCategoryName` slider), composed on top of the
    // display-DPI scale that `D2DRenderer::ApplyCurrentTransformToContext`
    // already applies. Reading `NONCLIENTMETRICS.lfMessageFont.lfHeight`
    // (the previous code) was wrong: that value is the system UI font in
    // physical pixels and *already includes* the display-DPI scale, so
    // composing it with the renderer's DPI scale produced ~2× oversized
    // text at 150% Windows display scale (the bug the user saw).
    //
    // The Windows-correct accessibility scale source is
    // `HKCU\Software\Microsoft\Accessibility\TextScaleFactor` (a DWORD
    // percent, 100-225, absent at 100), the Settings > Accessibility >
    // Text size slider (#889). Moving the slider broadcasts WM_SETTINGCHANGE,
    // which re-runs this through App::RefreshFontScale.
    int percent = _textScaleOverridePercent > 0 ? _textScaleOverridePercent : ReadSystemTextScalePercent();
    float newScale = static_cast<float>(percent) / 100.0f;
    if (std::abs(newScale - _fontScaleFactor) > 0.001f) {
        _fontScaleFactor = newScale;
        _formatCache.clear();
        // Both derived caches are keyed on the pre-change fontSize values
        // callers were passing, so drop them with the formats they were built
        // from (mirrors CoreTextEngine::RefreshFontScale). SetContentScale is
        // deliberately NOT a clear site on either platform: measurements and
        // font metrics are in logical units and do not move with zoom - only
        // the Mac's rasterized texture cache / glyph atlas do.
        _fontMetricsCache.clear();
        _measureLruList.clear();
        _measureLruMap.clear();
        // Built layouts hold the formats they were built from (#1321).
        _layoutCache.Clear();
    }
}

int DirectWriteEngine::ReadSystemTextScalePercent() {
    DWORD value = 0;
    DWORD size = sizeof(value);
    LSTATUS status = RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Accessibility",
                                  L"TextScaleFactor", RRF_RT_REG_DWORD, nullptr, &value, &size);
    if (status != ERROR_SUCCESS) return 100;
    // The slider's range; anything outside it is not a value Settings wrote.
    return std::clamp(static_cast<int>(value), 100, 225);
}

bool DirectWriteEngine::RegisterFont(const std::string& filePath) {
    std::wstring wpath = os::Utf8ToWide(filePath.c_str());
    int result = AddFontResourceExW(wpath.c_str(), FR_PRIVATE, 0);
    return result > 0;
}

std::vector<std::string> DirectWriteEngine::GetAvailableSystemFonts() {
    if (_systemFontsCached) return _systemFontFamilies;

    std::vector<std::string> families;
    ComPtr<IDWriteFontCollection> collection;
    if (_factory && SUCCEEDED(_factory->GetSystemFontCollection(collection.GetAddressOf(), FALSE)) && collection) {
        UINT32 count = collection->GetFontFamilyCount();
        families.reserve(count);
        for (UINT32 i = 0; i < count; i++) {
            ComPtr<IDWriteFontFamily> family;
            if (FAILED(collection->GetFontFamily(i, family.GetAddressOf())) || !family) continue;
            ComPtr<IDWriteLocalizedStrings> names;
            if (FAILED(family->GetFamilyNames(names.GetAddressOf())) || !names) continue;

            UINT32 index = 0;
            BOOL exists = FALSE;
            if (FAILED(names->FindLocaleName(L"en-us", &index, &exists)) || !exists) {
                index = 0;
            }
            UINT32 len = 0;
            if (FAILED(names->GetStringLength(index, &len)) || len == 0) continue;
            std::wstring wname(len + 1, L'\0');
            if (FAILED(names->GetString(index, wname.data(), len + 1))) continue;
            wname.resize(len);

            std::string name = os::WideToUtf8(wname.c_str());
            if (name.empty()) continue;
            families.push_back(std::move(name));
        }
    }

    // Sort case-insensitively and de-dupe for a stable, tidy picker list.
    std::sort(families.begin(), families.end(), [](const std::string& a, const std::string& b) {
        return _stricmp(a.c_str(), b.c_str()) < 0;
    });
    families.erase(std::unique(families.begin(), families.end()), families.end());

    _systemFontFamilies = std::move(families);
    // Latch the cache only on success: a transient enumeration failure must
    // not empty the font picker for the whole session.
    _systemFontsCached = !_systemFontFamilies.empty();
    return _systemFontFamilies;
}

namespace {

// Build a transient `IDWriteTextLayout` for cursor / hit-test math. Mirrors
// what `Measure()` does just above but extracted so HitTest +
// GetOffsetForIndex don't duplicate the format-cache + spacing setup.
// Returns an empty ComPtr on any failure (caller falls back to 0/empty).
ComPtr<IDWriteTextLayout> BuildLayout(IDWriteFactory* factory,
                                       IDWriteTextFormat* format,
                                       const std::wstring& wtext,
                                       const TextStyle& style,
                                       const FontMetrics& fm,
                                       float maxWidth) {
    ComPtr<IDWriteTextLayout> layout;
    if (!factory || !format || wtext.empty()) return layout;
    HRESULT hr = factory->CreateTextLayout(
        wtext.c_str(),
        static_cast<UINT32>(wtext.length()),
        format,
        maxWidth > 0 ? maxWidth : 10000.0f,
        10000.0f,
        layout.GetAddressOf());
    if (FAILED(hr)) {
        layout.Reset();
        return layout;
    }
    ApplyCharacterSpacing(layout.Get(), style, wtext.length());
    // Mirror Measure() and Draw(): always set UNIFORM line spacing so
    // HitTest / GetOffsetForIndex / GetLineInfo see the same stride the
    // renderer used.
    if (style.lineHeight > 0.0f) {
        layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM,
                                style.lineHeight, style.lineHeight * 0.8f);
    } else {
        float naturalStride = fm.ascent + fm.descent;
        if (naturalStride > 0.0f) {
            layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM,
                                    naturalStride, fm.ascent);
        }
    }
    // Horizontal alignment must match Draw so the geometry queries (HitTest /
    // GetOffsetForIndex / GetLineInfo) see the same aligned line positions the
    // renderer produced — omitting it made them assume left alignment while
    // Draw centered/right-aligned the glyphs. Gated on a real maxWidth exactly
    // like Draw: with the 10000pt fallback width, centering would push glyphs
    // thousands of px right. Left/leading is the cached format default.
    if (maxWidth > 0) {
        if (style.textAlign == TextAlign::Center) {
            layout->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);
        } else if (style.textAlign == TextAlign::Right) {
            layout->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_TRAILING);
        }
    }
    return layout;
}

// Walk a UTF-8 byte index forward through `text` and count how many UTF-16
// code units that corresponds to. DirectWrite text positions are UTF-16
// code units; our text model is UTF-8 byte offsets (matches the macOS
// CoreText path via `MagerieUTF16ToUTF8Bytes`).
UINT32 Utf8ByteIndexToUtf16Units(const std::string& text, size_t byteIdx) {
    if (byteIdx == 0) return 0;
    if (byteIdx >= text.size()) byteIdx = text.size();
    int wlen = ::MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(byteIdx),
                                      nullptr, 0);
    return wlen > 0 ? static_cast<UINT32>(wlen) : 0;
}

// Inverse: UTF-16 code-unit position back to UTF-8 byte offset.
size_t Utf16UnitsToUtf8ByteIndex(const std::string& text, UINT32 wUnits) {
    if (wUnits == 0) return 0;
    // Re-encode the UTF-8 prefix-by-prefix into wide, count units. Cheaper:
    // round-trip the first wUnits wide chars to UTF-8 and take byte count.
    const std::wstring wtext = os::Utf8ToWide(text);
    if (wtext.empty()) return 0;
    if (wUnits > wtext.size()) wUnits = static_cast<UINT32>(wtext.size());
    int u8len = ::WideCharToMultiByte(CP_UTF8, 0, wtext.data(), static_cast<int>(wUnits),
                                       nullptr, 0, nullptr, nullptr);
    return u8len > 0 ? static_cast<size_t>(u8len) : 0;
}

} // namespace

bool DirectWriteEngine::BuildSegmentedLayout(const std::string& text, const TextStyle& style,
                                             const std::vector<TextSegment>& segments, float maxWidth,
                                             IDWriteTextFormat* format, CachedTextLayout& out) {
    std::wstring wtext = os::Utf8ToWide(text.c_str());

    ComPtr<IDWriteTextLayout> layout;
    HRESULT hr = _factory->CreateTextLayout(
        wtext.c_str(),
        static_cast<UINT32>(wtext.length()),
        format,
        maxWidth > 0 ? maxWidth : 10000.0f,
        10000.0f,
        layout.GetAddressOf()
    );
    if (FAILED(hr)) return false;

    DWRITE_TEXT_RANGE allRange = {0, static_cast<UINT32>(wtext.length())};

    ApplyCharacterSpacing(layout.Get(), style, wtext.length());

    FontMetrics fmEarly = GetFontMetrics(style);
    if (style.lineHeight > 0.0f) {
        layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, style.lineHeight, style.lineHeight * 0.8f);
    } else {
        float naturalStride = fmEarly.ascent + fmEarly.descent;
        if (naturalStride > 0.0f) {
            layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, naturalStride, fmEarly.ascent);
        }
    }

    // Horizontal alignment (see the single-color Draw for rationale + gate).
    if (maxWidth > 0) {
        if (style.textAlign == TextAlign::Center) {
            layout->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);
        } else if (style.textAlign == TextAlign::Right) {
            layout->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_TRAILING);
        }
    }

    if (style.textDecoration & 1) layout->SetUnderline(TRUE, allRange);
    if (style.textDecoration & 2) layout->SetStrikethrough(TRUE, allRange);

    // Apply per-segment font overrides, and give each segment a brush as its
    // drawing effect: DrawTextLayout uses it for that range's glyph runs,
    // falling back to the default brush. The entry keeps the brushes; Draw
    // sets each one's color before every draw.
    ID2D1DeviceContext* ctx = _renderer->GetD2DContext();
    out.brushContext = ctx;
    const float opacity = static_cast<float>(_renderer->GetCurrentOpacity());
    size_t utf8Pos = 0;
    for (size_t i = 0; i < segments.size(); i++) {
        const TextSegment& seg = segments[i];
        if (seg.text.empty()) { utf8Pos += seg.text.size(); continue; }
        size_t utf8End = utf8Pos + seg.text.size();

        UINT32 wStart = Utf8ByteIndexToUtf16Units(text, utf8Pos);
        UINT32 wEnd   = Utf8ByteIndexToUtf16Units(text, utf8End);
        if (wEnd > wStart) {
            DWRITE_TEXT_RANGE range = {wStart, wEnd - wStart};

            if (seg.hasFontWeight) {
                layout->SetFontWeight(static_cast<DWRITE_FONT_WEIGHT>(static_cast<int>(seg.fontWeight)), range);
            }
            if (seg.hasFontSize && seg.fontSize > 0.0f) {
                layout->SetFontSize(seg.fontSize, range);
            }
            if (seg.hasFontStyle) {
                DWRITE_FONT_STYLE dfs = (seg.fontStyle == FontStyle::Italic)
                    ? DWRITE_FONT_STYLE_ITALIC : DWRITE_FONT_STYLE_NORMAL;
                layout->SetFontStyle(dfs, range);
            }
            // Underline / line-through over the style's: D2D draws them in
            // the range's drawing effect, the segment's colour.
            if (seg.hasTextDecoration) {
                layout->SetUnderline((seg.textDecoration & 1) ? TRUE : FALSE, range);
                layout->SetStrikethrough((seg.textDecoration & 2) ? TRUE : FALSE, range);
            }

            D2D1_COLOR_F d2dColor = D2D1::ColorF(seg.color.r, seg.color.g, seg.color.b, seg.color.a * opacity);
            ComPtr<ID2D1SolidColorBrush> brush;
            if (ctx && SUCCEEDED(ctx->CreateSolidColorBrush(d2dColor, brush.GetAddressOf()))) {
                layout->SetDrawingEffect(brush.Get(), range);
                out.segmentBrushes.emplace_back(i, std::move(brush));
            }
        }

        utf8Pos = utf8End;
    }

    layout->GetMetrics(&out.metrics);
    out.layout = std::move(layout);
    out.bytes = DirectWriteLayoutCache::EstimateBytes(wtext.length()) + out.segmentBrushes.size() * 64;
    return true;
}

void DirectWriteEngine::Draw(IRenderer& renderer, const std::string& text, const TextStyle& style,
                              const std::vector<TextSegment>& segments, const Point& origin, float maxWidth) {
    if (text.empty() || segments.empty() || !_renderer) return;

    IDWriteTextFormat* format = GetTextFormat(style);
    if (!format) return;

    DirectWriteLayoutCache::Key key = DirectWriteLayoutCache::MakeKey(text, style, maxWidth, &segments);
    CachedTextLayout built;
    // Brushes belong to the context that made them: an entry from another
    // context is not served, and the rebuild replaces it.
    const CachedTextLayout* entry = _layoutCache.Find(key, _renderer->GetD2DContext());
    if (!entry) {
        if (!BuildSegmentedLayout(text, style, segments, maxWidth, format, built)) return;
        entry = _layoutCache.Store(std::move(key), built);
        if (!entry) entry = &built;
    }

    // This draw's colors: each segment's color at the current opacity, set
    // on the brush that is its range's drawing effect. D2D reads a brush's
    // color when the draw is issued (the renderer's one _brush relies on it).
    const float opacity = static_cast<float>(_renderer->GetCurrentOpacity());
    for (const auto& [index, brush] : entry->segmentBrushes) {
        const Color& c = segments[index].color;
        brush->SetColor(D2D1::ColorF(c.r, c.g, c.b, c.a * opacity));
    }

    FontMetrics fmEarly = GetFontMetrics(style);
    float capH = SafeCapHeight(fmEarly, style.fontSize);
    float yShift = DrawOriginShiftFor(style, fmEarly, capH)
                 + BaselineSnapDelta(origin.y, style, fmEarly, capH, _contentScale);
    Rect textRect(origin.x, origin.y + yShift, entry->metrics.width, entry->metrics.height);
    _renderer->DrawText(textRect, entry->layout.Get(), style.color);
}


// ── Monospace cell-grid drawing (#561) ────────────────────────────────────
//
// DirectWrite twin of CoreTextEngine::DrawMonospaceCells; that override is the
// algorithm spec. Same contract: cluster i is pinned to
// origin.x + startCell(i) * cellWidth, intra-cluster glyph offsets preserved.
//
// Mechanism differs because DirectWrite has no CTRun equivalent to read
// positions out of. A layout hands its shaped DWRITE_GLYPH_RUNs to an
// IDWriteTextRenderer callback, so we pass one that REWRITES the per-glyph
// advances before forwarding to D2D: for each cluster, the last glyph's
// advance absorbs whatever it takes to make the cluster's total advance
// exactly cellCount * cellWidth. Everything downstream of a wide fallback
// cluster therefore lands back on the grid.
//
// Cost is one layout and (typically) one DrawGlyphRun per attribute run per
// frame - the same shape as the DrawTextLayout path it replaces, which is
// what keeps the #561 P3 flood budget (60 fps, ~1.7 ms/frame) intact.
// Per-cluster draws would have been ~235 calls per row instead of ~1.
//
// SetCharacterSpacing's minimumAdvanceWidth cannot do this job: it only pads a
// NARROW cluster up to the cell and has no way to pull a wide one back in.
namespace {

class GridCellGlyphRenderer final : public IDWriteTextRenderer {
public:
    GridCellGlyphRenderer(D2DRenderer* renderer, const Color& color,
                          const std::vector<int>& clusterStartCell,
                          const std::vector<UINT32>& clusterUtf16Start,
                          float originX, float cellWidth)
        : _renderer(renderer), _color(color),
          _clusterStartCell(clusterStartCell), _clusterUtf16Start(clusterUtf16Start),
          _originX(originX), _cellWidth(cellWidth) {}

    bool SawColorFont() const { return _sawColorFont; }

    IFACEMETHOD(DrawGlyphRun)(void*, FLOAT baselineOriginX, FLOAT baselineOriginY,
                              DWRITE_MEASURING_MODE measuringMode,
                              DWRITE_GLYPH_RUN const* glyphRun,
                              DWRITE_GLYPH_RUN_DESCRIPTION const* runDesc,
                              IUnknown*) override {
        if (!glyphRun || glyphRun->glyphCount == 0 || !_renderer) return S_OK;

        // Colour fonts (emoji) would come out monochrome through DrawGlyphRun.
        // Flag it and draw nothing; the caller redraws the row per cluster.
        if (glyphRun->fontFace) {
            ComPtr<IDWriteFontFace2> face2;
            if (SUCCEEDED(glyphRun->fontFace->QueryInterface(IID_PPV_ARGS(face2.GetAddressOf()))) &&
                face2 && face2->IsColorFont()) {
                _sawColorFont = true;
                return S_OK;
            }
        }

        // RTL runs reverse the advance direction; terminals are LTR, and
        // rewriting advances under a mirrored pen would misplace the run.
        // Pass those through untouched rather than corrupt them.
        const bool rtl = (glyphRun->bidiLevel & 1) != 0;
        if (rtl || !runDesc || !runDesc->clusterMap || runDesc->stringLength == 0) {
            _renderer->DrawGlyphRun(baselineOriginX, baselineOriginY, glyphRun,
                                    (int)measuringMode, _color);
            return S_OK;
        }

        // Map this run's glyphs to our clusters. clusterMap[t] is the glyph
        // index (run-relative) that text position t starts at, monotonically
        // non-decreasing, so walking text positions partitions the glyphs.
        const UINT32 glyphCount = glyphRun->glyphCount;
        _advances.assign(glyphRun->glyphAdvances,
                         glyphRun->glyphAdvances + glyphCount);

        // firstCluster: the cluster the run's first glyph belongs to - the
        // anchor the whole run is repositioned from.
        const size_t firstCluster = ClusterOf(runDesc->textPosition);

        size_t cluster = firstCluster;
        UINT32 clusterFirstGlyph = 0;
        for (UINT32 t = 0; t <= runDesc->stringLength; t++) {
            const bool atEnd = (t == runDesc->stringLength);
            const size_t c = atEnd ? SIZE_MAX : ClusterOf(runDesc->textPosition + t);
            if (!atEnd && c == cluster) continue;

            const UINT32 glyphEnd = atEnd ? glyphCount : runDesc->clusterMap[t];
            if (glyphEnd > clusterFirstGlyph && cluster < _clusterStartCell.size()) {
                // Target advance = this cluster's grid span. Derive it from the
                // start cells so a 2-cell CJK cluster gets 2 * cellWidth.
                const int startCell = _clusterStartCell[cluster];
                const int nextCell = (cluster + 1 < _clusterStartCell.size())
                    ? _clusterStartCell[cluster + 1]
                    : startCell + 1;
                const float target = (float)(nextCell - startCell) * _cellWidth;

                float carried = 0.0f;
                for (UINT32 g = clusterFirstGlyph; g + 1 < glyphEnd; g++) carried += _advances[g];
                // The last glyph absorbs the correction. Never negative: a
                // cluster wider than its cells overlaps the next one, which is
                // exactly what a terminal grid does with an oversized glyph.
                _advances[glyphEnd - 1] = std::max(0.0f, target - carried);
            }
            if (atEnd) break;
            cluster = c;
            clusterFirstGlyph = glyphEnd;
        }

        DWRITE_GLYPH_RUN forced = *glyphRun;
        forced.glyphAdvances = _advances.data();

        // Anchor on the GRID, not on where natural shaping left the pen: a
        // run that starts mid-string (a font-fallback segment) would otherwise
        // inherit the drift of everything before it.
        const float forcedX = (firstCluster < _clusterStartCell.size())
            ? _originX + _clusterStartCell[firstCluster] * _cellWidth
            : baselineOriginX;
        _renderer->DrawGlyphRun(forcedX, baselineOriginY, &forced, (int)measuringMode, _color);
        return S_OK;
    }

    // Underline / strikethrough are driven by style.textDecoration, which
    // routes to the per-cluster fallback before this renderer is used.
    IFACEMETHOD(DrawUnderline)(void*, FLOAT, FLOAT, DWRITE_UNDERLINE const*, IUnknown*) override { return S_OK; }
    IFACEMETHOD(DrawStrikethrough)(void*, FLOAT, FLOAT, DWRITE_STRIKETHROUGH const*, IUnknown*) override { return S_OK; }
    IFACEMETHOD(DrawInlineObject)(void*, FLOAT, FLOAT, IDWriteInlineObject*, BOOL, BOOL, IUnknown*) override { return S_OK; }

    IFACEMETHOD(IsPixelSnappingDisabled)(void*, BOOL* disabled) override {
        if (disabled) *disabled = FALSE;
        return S_OK;
    }
    IFACEMETHOD(GetCurrentTransform)(void*, DWRITE_MATRIX* transform) override {
        if (!transform) return E_POINTER;
        D2D1_MATRIX_3X2_F m = D2D1::Matrix3x2F::Identity();
        if (_renderer) {
            if (ID2D1DeviceContext* ctx = _renderer->GetD2DContext()) ctx->GetTransform(&m);
        }
        transform->m11 = m.m11; transform->m12 = m.m12;
        transform->m21 = m.m21; transform->m22 = m.m22;
        transform->dx = m.dx;   transform->dy = m.dy;
        return S_OK;
    }
    IFACEMETHOD(GetPixelsPerDip)(void*, FLOAT* pixelsPerDip) override {
        if (pixelsPerDip) *pixelsPerDip = 1.0f;
        return S_OK;
    }

    // Stack-allocated for one Draw call, so refcounting is a formality.
    IFACEMETHOD_(ULONG, AddRef)() override { return 1; }
    IFACEMETHOD_(ULONG, Release)() override { return 1; }
    IFACEMETHOD(QueryInterface)(REFIID iid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (iid == __uuidof(IDWriteTextRenderer) || iid == __uuidof(IDWritePixelSnapping) ||
            iid == IID_IUnknown) {
            *ppv = this;
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }

private:
    size_t ClusterOf(UINT32 utf16Index) const {
        // Largest i with _clusterUtf16Start[i] <= utf16Index.
        size_t lo = 0, hi = _clusterStartCell.size();
        if (hi == 0) return 0;
        while (lo + 1 < hi) {
            const size_t mid = (lo + hi) / 2;
            if (_clusterUtf16Start[mid] <= utf16Index) lo = mid; else hi = mid;
        }
        return lo;
    }

    D2DRenderer* _renderer;
    Color _color;
    const std::vector<int>& _clusterStartCell;
    const std::vector<UINT32>& _clusterUtf16Start;
    float _originX;
    float _cellWidth;
    std::vector<FLOAT> _advances;
    bool _sawColorFont = false;
};

} // namespace

void DirectWriteEngine::DrawMonospaceCells(IRenderer& renderer, const std::string& text,
                                           const uint16_t* clusterByteLens,
                                           const uint8_t* clusterCellWidths,
                                           size_t clusterCount,
                                           const TextStyle& style, const Point& origin,
                                           float cellWidth) {
    if (text.empty() || clusterCount == 0 || cellWidth <= 0.0f) return;
    if (!_renderer || !clusterByteLens || !clusterCellWidths) return;

    // Cluster tables: grid start cell + UTF-16 start (DirectWrite string
    // positions are UTF-16 code units; count them off the UTF-8 bytes).
    std::vector<int> clusterStartCell(clusterCount + 1);
    std::vector<UINT32> clusterUtf16Start(clusterCount + 1);
    {
        int cellCursor = 0;
        UINT32 u16 = 0;
        size_t byte = 0;
        for (size_t i = 0; i < clusterCount; i++) {
            clusterStartCell[i] = cellCursor;
            clusterUtf16Start[i] = u16;
            cellCursor += clusterCellWidths[i];
            const size_t end = std::min(byte + clusterByteLens[i], text.size());
            while (byte < end) {
                const unsigned char b = (unsigned char)text[byte];
                const size_t len = b < 0x80 ? 1 : (b & 0xE0) == 0xC0 ? 2 : (b & 0xF0) == 0xE0 ? 3 : 4;
                u16 += (len == 4) ? 2 : 1;
                byte += len;
            }
        }
        clusterStartCell[clusterCount] = cellCursor;
        clusterUtf16Start[clusterCount] = u16;
    }

    // Correct-but-slower fallback: one Draw per non-blank cluster at its exact
    // column. Mirrors the CoreText override's fallback, and covers the same
    // cases (decorated / shadow styles, colour glyphs).
    auto perClusterFallback = [&]() {
        size_t byte = 0;
        for (size_t i = 0; i < clusterCount; i++) {
            const size_t len = std::min((size_t)clusterByteLens[i], text.size() - byte);
            std::string cluster = text.substr(byte, len);
            byte += len;
            if (cluster.empty() || cluster == " ") continue;
            Draw(renderer, cluster, style,
                 Point(origin.x + clusterStartCell[i] * cellWidth, origin.y), 0.0f);
        }
    };

    const bool isShadowRender = style.color.a < 0.99f;
    if (isShadowRender || style.textDecoration != 0) {
        perClusterFallback();
        return;
    }

    IDWriteTextFormat* format = GetTextFormat(style);
    if (!format) return;
    std::wstring wtext = os::Utf8ToWide(text.c_str());
    if (wtext.empty()) return;

    ComPtr<IDWriteTextLayout> layout;
    if (FAILED(_factory->CreateTextLayout(wtext.c_str(), (UINT32)wtext.length(), format,
                                          10000.0f, 10000.0f, layout.GetAddressOf())) || !layout) {
        perClusterFallback();
        return;
    }

    // Same vertical model as Draw(): UNIFORM line spacing, then the
    // cap-centred origin shift + baseline snap. The renderer callback gets the
    // baseline DirectWrite computes from that, so rows stay identical to the
    // DrawTextLayout path they replace.
    FontMetrics fm = GetFontMetrics(style);
    if (style.lineHeight > 0.0f) {
        layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM,
                               style.lineHeight, style.lineHeight * 0.8f);
    } else {
        const float naturalStride = fm.ascent + fm.descent;
        if (naturalStride > 0.0f) {
            layout->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, naturalStride, fm.ascent);
        }
    }

    const float capH = SafeCapHeight(fm, style.fontSize);
    const float yShift = DrawOriginShiftFor(style, fm, capH)
                       + BaselineSnapDelta(origin.y, style, fm, capH, _contentScale);

    GridCellGlyphRenderer gridRenderer(_renderer, style.color, clusterStartCell,
                                       clusterUtf16Start, origin.x, cellWidth);
    if (FAILED(layout->Draw(nullptr, &gridRenderer, origin.x, origin.y + yShift))) {
        perClusterFallback();
        return;
    }
    // A colour font (emoji) reached the glyph path and was skipped rather than
    // rendered monochrome - redraw the row the slow, correct way.
    if (gridRenderer.SawColorFont()) perClusterFallback();
}

// Hit-test a point against the laid-out text. Mirror of CoreText's
// CTLineGetStringIndexForPosition / frame-walk in CoreTextEngine.mm. We
// take logical text-relative coords (origin is the start of the text); the
// caller has already subtracted any padding / scroll offset.
TextHitResult DirectWriteEngine::HitTest(const std::string& text, const TextStyle& style,
                                          float maxWidth, float x, float y) {
    TextHitResult result{};
    if (text.empty()) return result;

    IDWriteTextFormat* format = GetTextFormat(style);
    std::wstring wtext = os::Utf8ToWide(text.c_str());
    FontMetrics fm = GetFontMetrics(style);
    auto layout = BuildLayout(_factory.Get(), format, wtext, style, fm, maxWidth);
    if (!layout) return result;

    // Natural-mode slot parity with GetLineInfo: GetLineInfo bakes the
    // cap-centered draw shift (DrawOriginShiftFor) into the box-local originY it
    // reports, and callers compare clicks against those shifted line slots.
    // HitTestPoint expects layout-internal y, so convert the incoming box-local
    // y back by the same shift. Without it, clicks near a line boundary land on
    // the neighboring line for fonts where descent > ascent - capHeight.
    // capTrim / explicit lineHeight tile slots from the box top (no shift; see
    // GetLineInfo), so only natural mode adjusts.
    float yShift = 0.0f;
    if (!style.capTrim && style.lineHeight <= 0.0f) {
        float capH = SafeCapHeight(fm, style.fontSize);
        yShift = DrawOriginShiftFor(style, fm, capH);
    }

    BOOL isTrailingHit = FALSE;
    BOOL isInside = FALSE;
    DWRITE_HIT_TEST_METRICS hm = {};
    if (FAILED(layout->HitTestPoint(x, y - yShift, &isTrailingHit, &isInside, &hm))) {
        return result;
    }
    // textPosition is the start of the hit code-unit run; isTrailingHit
    // means the point is in the right half (= caret should land *after*
    // this glyph). Match the macOS behavior of advancing the index when
    // trailing, so the returned charIndex is "caret position", not
    // "glyph index."
    UINT32 wPos = hm.textPosition + (isTrailingHit ? hm.length : 0);
    result.charIndex = Utf16UnitsToUtf8ByteIndex(text, wPos);
    result.isTrailing = isTrailingHit != FALSE;
    return result;
}

// Return the X-offset of the caret immediately before `charIndex`
// (UTF-8 byte offset). DirectWrite's `HitTestTextPosition` does exactly
// this, with `isTrailingHit=FALSE` meaning "leading edge of the glyph
// at position N", which is what a caret cares about.
float DirectWriteEngine::GetOffsetForIndex(const std::string& text, const TextStyle& style,
                                            float maxWidth, size_t charIndex) {
    if (text.empty()) return 0.0f;

    IDWriteTextFormat* format = GetTextFormat(style);
    std::wstring wtext = os::Utf8ToWide(text.c_str());
    FontMetrics fm = GetFontMetrics(style);
    auto layout = BuildLayout(_factory.Get(), format, wtext, style, fm, maxWidth);
    if (!layout) return 0.0f;

    UINT32 wPos = Utf8ByteIndexToUtf16Units(text, charIndex);
    FLOAT px = 0.0f, py = 0.0f;
    DWRITE_HIT_TEST_METRICS hm = {};
    if (FAILED(layout->HitTestTextPosition(wPos, FALSE, &px, &py, &hm))) {
        return 0.0f;
    }
    return px;
}

std::vector<LineInfo> DirectWriteEngine::GetLineInfo(const std::string& text, const TextStyle& style,
                                                      float maxWidth) {
    if (text.empty()) return {};

    IDWriteTextFormat* format = GetTextFormat(style);
    std::wstring wtext = os::Utf8ToWide(text.c_str());
    FontMetrics fm = GetFontMetrics(style);
    auto layout = BuildLayout(_factory.Get(), format, wtext, style, fm, maxWidth);
    if (!layout) return {};

    // DirectWrite returns one DWRITE_LINE_METRICS per visual line — hard
    // newlines AND soft-wrap breaks both produce separate entries when
    // maxWidth bounds the layout. Two-call pattern: first call gets the
    // required count via E_NOT_SUFFICIENT_BUFFER; second fills the vector.
    UINT32 needed = 0;
    HRESULT hr = layout->GetLineMetrics(nullptr, 0, &needed);
    if (FAILED(hr) && hr != E_NOT_SUFFICIENT_BUFFER) return {};
    if (needed == 0) return {};

    std::vector<DWRITE_LINE_METRICS> metrics(needed);
    UINT32 actual = 0;
    if (FAILED(layout->GetLineMetrics(metrics.data(), needed, &actual))) return {};

    std::vector<LineInfo> out;
    out.reserve(actual);

    // Box-local shift: under cap-centered geometry the engine internally
    // shifts the layout by yShift to place the first baseline at the
    // cap-centered target. DirectWrite's GetLineMetrics reports originY in
    // the LAYOUT's internal coords (0..N*stride), so consumers using
    // `drawOrigin.y + line.originY` as a box-local slot top miss yShift and
    // place their bg / selection slots above the actual line content. We
    // bake yShift in here for natural mode so slots align with descenders.
    // Explicit lineHeight and capTrim keep originY at layout-internal so
    // slots tile from box top (each slot is lineHeight or capH tall and
    // the cap-mass centres within it).
    float yShift = 0.0f;
    if (!style.capTrim && style.lineHeight <= 0.0f) {
        float capH = SafeCapHeight(fm, style.fontSize);
        yShift = DrawOriginShiftFor(style, fm, capH);
    }

    // originX is the line's left content edge inside maxWidth: 0 for
    // left/leading alignment, positive for center/right (the layout positions
    // each line within maxWidth). Only non-left aligned text needs the per-line
    // hit-test — HitTestTextPosition at the line's first code unit returns that
    // leading edge x, matching what Draw rendered (BuildLayout set the same
    // alignment on this layout). GetOffsetForIndex reports box-absolute x the
    // same way, so TextElement's selection spans line up.
    bool aligned = (maxWidth > 0) && (style.textAlign != TextAlign::Left);

    UINT32 wOffset = 0;
    float y = 0.0f;
    for (UINT32 i = 0; i < actual; ++i) {
        const DWRITE_LINE_METRICS& lm = metrics[i];
        // length includes the trailing newline (if any); we record the
        // *content* end (matches CoreText's convention so JS-side cursor
        // math doesn't have to special-case the \n byte). The next line's
        // start always begins at wOffset + lm.length.
        UINT32 wEndContent = wOffset + lm.length - lm.newlineLength;
        LineInfo li{};
        li.startIndex = Utf16UnitsToUtf8ByteIndex(text, wOffset);
        li.endIndex   = Utf16UnitsToUtf8ByteIndex(text, wEndContent);
        li.originX    = 0.0f;
        if (aligned) {
            FLOAT lx = 0.0f, ly = 0.0f;
            DWRITE_HIT_TEST_METRICS lineHm = {};
            if (SUCCEEDED(layout->HitTestTextPosition(wOffset, FALSE, &lx, &ly, &lineHm))) {
                li.originX = lx;
            }
        }
        li.originY    = y + yShift;
        li.height     = lm.height;
        out.push_back(li);
        y += lm.height;
        wOffset += lm.length;
    }
    // CoreText's framesetter emits NO visual line for the empty row after a
    // TRAILING newline (the caret's virtual row); DirectWrite emits one. The
    // shared TextInputElement virtual-row logic (ComputeMultilineContentHeight,
    // ComputeCursorPosition2D's atTrailingNewline branch, the active-line
    // highlight, the gutter number) is written against CoreText's convention
    // and reserves that row itself via VirtualRowStride, so leaving
    // DirectWrite's extra entry in place double-counts it: the multiline
    // content height came out ~1 line-stride taller than the Yoga box, the
    // Render scroll clamp then permitted a residual scroll, and the first line
    // rode up out of view on the single-line <-> trailing-newline path switch
    // (#420 Windows wrap-path drop). Drop the trailing empty line to
    // mirror CoreText. A text ending in '\n' always yields at least the
    // preceding content line plus this empty one, so out stays non-empty.
    if (!text.empty() && text.back() == '\n' && out.size() > 1) {
        out.pop_back();
    }
    return out;
}

} // namespace magerie
