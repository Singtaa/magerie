#include "platform/windows/DirectWriteLayoutCache.h"
#include "elements/TextElement.h"
#include <cstdio>
#include <cstdlib>
#include <list>
#include <unordered_map>

namespace magerie {

namespace {

struct KeyHash {
    std::size_t operator()(const DirectWriteLayoutCache::Key& k) const {
        std::size_t h = std::hash<std::string>()(k.text);
        auto mix = [&h](std::size_t v) { h ^= v + 0x9e3779b97f4a7c15ull + (h << 6) + (h >> 2); };
        mix(std::hash<std::string>()(k.fontFamily));
        mix(std::hash<float>()(k.fontSize));
        mix(static_cast<std::size_t>(k.weight));
        mix(static_cast<std::size_t>(k.fontStyle));
        mix(static_cast<std::size_t>(k.numberOfLines));
        mix(static_cast<std::size_t>(k.overflow));
        mix(std::hash<float>()(k.letterSpacing));
        mix(std::hash<float>()(k.monospaceCellWidth));
        mix(std::hash<float>()(k.lineHeight));
        mix(k.textDecoration);
        mix(static_cast<std::size_t>(k.textAlign));
        mix(std::hash<float>()(k.maxWidth));
        mix(k.segmented ? 1u : 0u);
        for (const DirectWriteLayoutCache::SegmentKey& s : k.segments) {
            mix(s.bytes);
            mix((s.hasFontWeight ? 1u : 0u) | (s.hasFontSize ? 2u : 0u) |
                (s.hasFontStyle ? 4u : 0u) | (s.hasTextDecoration ? 8u : 0u));
            mix(static_cast<std::size_t>(s.fontWeight));
            mix(std::hash<float>()(s.fontSize));
            mix(static_cast<std::size_t>(s.fontStyle));
            mix(s.textDecoration);
        }
        return h;
    }
};

} // namespace

struct DirectWriteLayoutCache::Impl {
    using List = std::list<std::pair<Key, CachedTextLayout>>;
    List list;  // front = most recently drawn
    std::unordered_map<Key, List::iterator, KeyHash> map;
    size_t bytes = 0;
    uint64_t hits = 0;   // draws served from the cache
    uint64_t built = 0;  // draws that built a layout
    bool off = false;
};

DirectWriteLayoutCache::DirectWriteLayoutCache() : _impl(std::make_unique<Impl>()) {
    if (const char* off = std::getenv("MAGERIE_NO_TEXT_LAYOUT_CACHE")) _impl->off = off[0] == '1';
    // One line, so an on/off comparison shows the switch reached the app.
    if (_impl->off) std::fprintf(stderr, "[text-layout-cache] off (MAGERIE_NO_TEXT_LAYOUT_CACHE=1)\n");
}

DirectWriteLayoutCache::~DirectWriteLayoutCache() = default;

DirectWriteLayoutCache::Key DirectWriteLayoutCache::MakeKey(const std::string& text, const TextStyle& style,
                                                            float maxWidth,
                                                            const std::vector<TextSegment>* segments) {
    Key k;
    k.segmented = segments != nullptr;
    k.text = text;
    k.fontFamily = style.fontFamily;
    k.fontSize = style.fontSize;
    k.weight = style.weight;
    k.fontStyle = style.fontStyle;
    k.numberOfLines = style.numberOfLines;
    k.overflow = style.overflow;
    k.letterSpacing = style.letterSpacing;
    k.monospaceCellWidth = style.monospaceCellWidth;
    k.lineHeight = style.lineHeight;
    k.textDecoration = style.textDecoration;
    k.textAlign = style.textAlign;
    k.maxWidth = maxWidth;
    if (segments) {
        // Exactly what the segmented build reads from each segment: its byte
        // length (the range) and the overrides it applies.
        k.segments.reserve(segments->size());
        for (const TextSegment& seg : *segments) {
            SegmentKey s;
            s.bytes = seg.text.size();
            s.hasFontWeight = seg.hasFontWeight;
            if (s.hasFontWeight) s.fontWeight = seg.fontWeight;
            s.hasFontSize = seg.hasFontSize && seg.fontSize > 0.0f;
            if (s.hasFontSize) s.fontSize = seg.fontSize;
            s.hasFontStyle = seg.hasFontStyle;
            if (s.hasFontStyle) s.fontStyle = seg.fontStyle;
            s.hasTextDecoration = seg.hasTextDecoration;
            if (s.hasTextDecoration) s.textDecoration = seg.textDecoration;
            k.segments.push_back(s);
        }
    }
    return k;
}

// IDWriteTextLayout keeps per-character and per-glyph arrays (clusters, glyph
// indices, advances, offsets, line metrics) plus fixed overhead. Not
// measured; a deliberate overestimate so the budget binds early rather than
// late.
size_t DirectWriteLayoutCache::EstimateBytes(size_t utf16Units) {
    return 1024 + utf16Units * 64;
}

const CachedTextLayout* DirectWriteLayoutCache::Find(const Key& key, ID2D1DeviceContext* brushContext) {
    if (_impl->off) return nullptr;
    auto it = _impl->map.find(key);
    if (it == _impl->map.end()) return nullptr;
    const CachedTextLayout& entry = it->second->second;
    if (!entry.segmentBrushes.empty() && entry.brushContext != brushContext) return nullptr;
    _impl->list.splice(_impl->list.begin(), _impl->list, it->second);
    ++_impl->hits;
    return &entry;
}

const CachedTextLayout* DirectWriteLayoutCache::Store(Key&& key, const CachedTextLayout& entry) {
    ++_impl->built;
    if (_impl->off) return nullptr;
    const size_t keyBytes = 2 * (sizeof(Key) + key.text.size() + key.fontFamily.size() +
                                 key.segments.size() * sizeof(SegmentKey));  // the list's and the map's copy
    const size_t bytes = sizeof(CachedTextLayout) + entry.bytes + keyBytes;
    if (bytes > kBudgetBytes / 8) return nullptr;
    if (auto existing = _impl->map.find(key); existing != _impl->map.end()) {
        _impl->bytes -= existing->second->second.bytes;
        _impl->list.erase(existing->second);
        _impl->map.erase(existing);
    }
    _impl->list.emplace_front(std::move(key), entry);
    _impl->list.front().second.bytes = bytes;
    _impl->map.emplace(_impl->list.front().first, _impl->list.begin());
    _impl->bytes += bytes;
    while (_impl->bytes > kBudgetBytes && _impl->list.size() > 1) {
        auto& oldest = _impl->list.back();
        _impl->bytes -= oldest.second.bytes;
        _impl->map.erase(oldest.first);
        _impl->list.pop_back();
    }
    return &_impl->list.front().second;
}

void DirectWriteLayoutCache::Clear() {
    _impl->map.clear();
    _impl->list.clear();
    _impl->bytes = 0;
}

void DirectWriteLayoutCache::GetStats(ITextEngine::TextLineCacheStats& out) const {
    out.hits = _impl->hits;
    out.shaped = _impl->built;
    out.entries = _impl->list.size();
    out.bytes = _impl->bytes;
    out.budgetBytes = kBudgetBytes;
}

} // namespace magerie
