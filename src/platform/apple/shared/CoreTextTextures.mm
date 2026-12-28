// CoreTextEngine's texture cache: text the glyph atlas cannot draw (wrapped,
// truncated, several colours) is rasterized once into a texture of its own and
// kept here while it is drawn. Bounded by count and by bytes.

#import "platform/apple/shared/CoreTextEngine.h"
#import <Metal/Metal.h>

namespace magerie {

const CoreTextEngine::CachedTexture* CoreTextEngine::FindTexture(const TextureCacheKey& key) {
    auto it = _lruMap.find(key);
    if (it == _lruMap.end()) return nullptr;
    _lruList.splice(_lruList.begin(), _lruList, it->second);
    it->second->second.frame = _frame;
    return &it->second->second;
}

void CoreTextEngine::StoreTexture(const TextureCacheKey& key, CachedTexture cached) {
    cached.bytes = [(__bridge id<MTLTexture>)cached.texture allocatedSize];
    cached.frame = _frame;
    while (_lruList.size() >= MAX_TEXTURE_CACHE_SIZE) DropOldestTexture();
    // Never what this frame or the one before drew: with more text on screen
    // than the budget, dropping that would rasterize the whole screen again on
    // every frame. The cache then holds the screen, and no more.
    while (!_lruList.empty() && _textureBytes + cached.bytes > MAX_TEXTURE_CACHE_BYTES
           && _lruList.back().second.frame + 1 < _frame) {
        DropOldestTexture();
    }
    _textureBytes += cached.bytes;
    _texturesDrawn++;
    _lruList.emplace_front(key, cached);
    _lruMap[key] = _lruList.begin();
}

void CoreTextEngine::DropOldestTexture() {
    auto& oldest = _lruList.back();
    _textureBytes -= oldest.second.bytes;
    if (oldest.second.texture) CFRelease(oldest.second.texture);
    _lruMap.erase(oldest.first);
    _lruList.pop_back();
}

void CoreTextEngine::ClearTextures() {
    while (!_lruList.empty()) DropOldestTexture();
}

bool CoreTextEngine::GetTextTextureCacheStats(TextLineCacheStats& out) {
    out.shaped = _texturesDrawn;
    out.entries = _lruList.size();
    out.bytes = _textureBytes;
    out.budgetBytes = MAX_TEXTURE_CACHE_BYTES;
    return true;
}

} // namespace magerie
