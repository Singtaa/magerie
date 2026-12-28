#include "renderer/TextureRegistry.h"
#include "renderer/ColorPaletteExtract.h"
#include "async/TaskQueue.h"
#include "async/DecodedImage.h"
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <list>
#include <sstream>
#include <utility>

namespace magerie {

struct TextureRegistry::DecodeCache {
    using DoneFn = std::function<void(const std::string&, int, int)>;
    struct Entry {
        std::string textureId;                 // holds one retain while cached
        int width = 0;
        int height = 0;
        std::list<std::string>::iterator lruIt; // position in lru
    };
    std::unordered_map<std::string, Entry> entries;
    std::list<std::string> lru;                 // front = most-recently-used key
    std::unordered_map<std::string, std::vector<DoneFn>> inFlight;
    static constexpr size_t kMaxEntries = 64;
    // The most that pictures nobody but the cache holds may take: six of
    // 2048 px with their mips (#1488: 64 of those were 1.4 GB).
    static constexpr uint64_t kMaxIdleBytes = 128ull * 1024 * 1024;
};

TextureRegistry::TextureRegistry(IRenderer* renderer)
    : _renderer(renderer), _decode(std::make_unique<DecodeCache>()) {
}

TextureRegistry::~TextureRegistry() {
    // Copies still in flight: their callers are going too.
    for (auto& req : _readbacks) {
        if (!_renderer) break;
        _renderer->CancelReadback(req.ticket);
        if (req.owned) _renderer->ReleaseTexture(req.owned);
    }
    _readbacks.clear();
    Clear();
}

std::string TextureRegistry::GenerateId() {
    uint64_t id = _nextId.fetch_add(1);
    std::ostringstream ss;
    ss << "tex_" << id;
    return ss.str();
}

std::string TextureRegistry::RegisterTexture(void* texture, int width, int height) {
    if (!texture) {
        return "";
    }

    std::string id = GenerateId();

    std::lock_guard<std::mutex> lock(_mutex);
    TextureEntry entry;
    entry.texture = texture;
    entry.width = width;
    entry.height = height;
    entry.refCount = 1;
    entry.isGPUTexture = true;

    _textures[id] = entry;
    _membershipGeneration.fetch_add(1, std::memory_order_relaxed);
    return id;
}

void* TextureRegistry::WriteTarget(const std::string& id) {
    void* texture = GetTexture(id);
    if (texture && _onContentChanged) _onContentChanged();
    return texture;
}

void* TextureRegistry::GetTexture(const std::string& id) const {
    std::lock_guard<std::mutex> lock(_mutex);
    auto it = _textures.find(id);
    if (it != _textures.end()) {
        return it->second.texture;
    }
    return nullptr;
}

bool TextureRegistry::GetTextureInfo(const std::string& id, int& width, int& height) const {
    std::lock_guard<std::mutex> lock(_mutex);
    auto it = _textures.find(id);
    if (it != _textures.end()) {
        width = it->second.width;
        height = it->second.height;
        return true;
    }
    return false;
}

bool TextureRegistry::GetTextureFormat(const std::string& id, IRenderer::ShaderOutputFormat& format) const {
    void* texture = GetTexture(id);
    if (!texture || !_renderer) return false;
    format = _renderer->GetTextureFormat(texture);
    return true;
}

uint64_t TextureRegistry::BytesOverRGBA8(const std::string& id) const {
    IRenderer::ShaderOutputFormat format = IRenderer::ShaderOutputFormat::RGBA8;
    if (id.empty() || !GetTextureFormat(id, format) || format == IRenderer::ShaderOutputFormat::RGBA8) return 0;
    int w = 0;
    int h = 0;
    if (!GetTextureInfo(id, w, h) || w <= 0 || h <= 0) return 0;
    const uint64_t extra = format == IRenderer::ShaderOutputFormat::RGBA32F ? 12 : 4;
    return static_cast<uint64_t>(w) * static_cast<uint64_t>(h) * extra;
}

std::string TextureRegistry::GetSourcePath(const std::string& id) const {
    std::lock_guard<std::mutex> lock(_mutex);
    auto it = _textures.find(id);
    return it != _textures.end() ? it->second.sourcePath : std::string();
}

void TextureRegistry::RetainTexture(const std::string& id) {
    std::lock_guard<std::mutex> lock(_mutex);
    auto it = _textures.find(id);
    if (it != _textures.end()) {
        it->second.refCount++;
    }
}

void TextureRegistry::ReleaseTexture(const std::string& id) {
    void* textureToRelease = nullptr;

    {
        std::lock_guard<std::mutex> lock(_mutex);
        auto it = _textures.find(id);
        if (it != _textures.end()) {
            it->second.refCount--;
            if (it->second.refCount == 1) _maybeIdle.store(true, std::memory_order_relaxed);
            if (it->second.refCount <= 0) {
                textureToRelease = it->second.texture;
                _textures.erase(it);
                _membershipGeneration.fetch_add(1, std::memory_order_relaxed);
            }
        }
    }

    // Release outside lock to avoid deadlock with renderer
    if (textureToRelease && _renderer) {
        _renderer->ReleaseTexture(textureToRelease);
    }
}

bool TextureRegistry::HasTexture(const std::string& id) const {
    std::lock_guard<std::mutex> lock(_mutex);
    return _textures.find(id) != _textures.end();
}

size_t TextureRegistry::GetTextureCount() const {
    std::lock_guard<std::mutex> lock(_mutex);
    return _textures.size();
}

bool TextureRegistry::ReadTextureData(const std::string& textureId, std::vector<uint8_t>& outData, int& outWidth, int& outHeight) {
    if (!_renderer) return false;

    void* texture = GetTexture(textureId);
    if (!texture) return false;

    if (!GetTextureInfo(textureId, outWidth, outHeight)) return false;

    outData.resize(outWidth * outHeight * 4);
    return _renderer->ReadTextureData(texture, outWidth, outHeight, outData.data());
}

uint64_t TextureRegistry::BeginReadback(const std::string& textureId) {
    if (!_renderer) return 0;
    void* texture = GetTexture(textureId);
    int w = 0, h = 0;
    if (!texture || !GetTextureInfo(textureId, w, h)) return 0;
    return _renderer->BeginReadback(texture, w, h);
}

IRenderer::ReadbackState TextureRegistry::PollReadback(uint64_t ticket, IRenderer::ReadbackView& out) {
    if (!_renderer || ticket == 0) return IRenderer::ReadbackState::Failed;
    return _renderer->PollReadback(ticket, out);
}

IRenderer::ReadbackState TextureRegistry::WaitReadback(uint64_t ticket, IRenderer::ReadbackView& out) {
    if (!_renderer || ticket == 0) return IRenderer::ReadbackState::Failed;
    return _renderer->WaitReadback(ticket, out);
}

void TextureRegistry::CancelReadback(uint64_t ticket) {
    if (_renderer && ticket != 0) _renderer->CancelReadback(ticket);
}

bool TextureRegistry::ReadbackThen(const std::string& textureId, ReadbackDone done) {
    if (!done) return false;
    const uint64_t ticket = BeginReadback(textureId);
    if (ticket == 0) return false;
    _readbacks.push_back({ ticket, std::move(done), nullptr });
    return true;
}

void TextureRegistry::TickReadbacks() {
    for (size_t i = 0; i < _readbacks.size();) {
        IRenderer::ReadbackView view;
        const IRenderer::ReadbackState st = PollReadback(_readbacks[i].ticket, view);
        if (st == IRenderer::ReadbackState::Pending) { i++; continue; }
        // Out of the list before the call: a callback may start another.
        PendingReadback landed = std::move(_readbacks[i]);
        _readbacks.erase(_readbacks.begin() + static_cast<std::ptrdiff_t>(i));
        landed.done(st, view);
        if (landed.owned && _renderer) _renderer->ReleaseTexture(landed.owned);
    }
    if (_maybeIdle.exchange(false, std::memory_order_relaxed)) TrimIdleDecodes();
}

void TextureRegistry::CopyReadbackToRGBA(const IRenderer::ReadbackView& view, uint8_t* out) {
    if (!view.data || !out || view.width <= 0 || view.height <= 0) return;
    const size_t row = static_cast<size_t>(view.width) * 4;
    const bool bgra = view.format == IRenderer::ReadbackFormat::BGRA8;
    for (int y = 0; y < view.height; ++y) {
        const uint8_t* src = view.data + static_cast<size_t>(y) * view.rowBytes;
        uint8_t* dst = out + static_cast<size_t>(y) * row;
        if (!bgra) {
            std::memcpy(dst, src, row);
            continue;
        }
        for (size_t i = 0; i < row; i += 4) {
            dst[i] = src[i + 2]; dst[i + 1] = src[i + 1]; dst[i + 2] = src[i]; dst[i + 3] = src[i + 3];
        }
    }
}

bool TextureRegistry::ReadTextureDataFloat(const std::string& textureId, std::vector<float>& outData, int& outWidth, int& outHeight) {
    if (!_renderer) return false;

    void* texture = GetTexture(textureId);
    if (!texture) return false;

    if (!GetTextureInfo(textureId, outWidth, outHeight)) return false;

    outData.resize((size_t)outWidth * (size_t)outHeight * 4);
    return _renderer->ReadTextureDataFloat(texture, outWidth, outHeight, outData.data());
}

bool TextureRegistry::ExportTextureToFile(const std::string& textureId, const std::string& path,
                                           const std::string& format, int quality, bool straight) {
    if (!_renderer) return false;

    void* texture = GetTexture(textureId);
    if (!texture) return false;

    int width = 0, height = 0;
    if (!GetTextureInfo(textureId, width, height)) return false;

    return _renderer->ExportTextureToFile(texture, width, height, path, format, quality, straight);
}

TextureRegistry::SweepResult TextureRegistry::SweepSince(uint64_t firstIdNumber, bool release) {
    std::vector<std::string> ids;
    {
        std::lock_guard<std::mutex> lock(_mutex);
        for (const auto& pair : _textures) {
            if (pair.first.compare(0, 4, "tex_") != 0) continue;
            if (std::strtoull(pair.first.c_str() + 4, nullptr, 10) >= firstIdNumber) ids.push_back(pair.first);
        }
    }
    SweepResult result;
    for (const std::string& id : ids) {
        int w = 0;
        int h = 0;
        if (!GetTextureInfo(id, w, h)) continue;
        result.count++;
        result.bytes += static_cast<uint64_t>(w > 0 ? w : 0) * static_cast<uint64_t>(h > 0 ? h : 0) * 4 + BytesOverRGBA8(id);
    }
    if (!release) return result;
    std::vector<void*> handles;
    {
        std::lock_guard<std::mutex> lock(_mutex);
        for (const std::string& id : ids) {
            auto it = _textures.find(id);
            if (it == _textures.end()) continue;
            handles.push_back(it->second.texture);
            _textures.erase(it);
        }
        _membershipGeneration.fetch_add(1, std::memory_order_relaxed);
    }
    // The decode cache holds ids: an entry naming a freed one would hand it out again.
    for (auto it = _decode->entries.begin(); it != _decode->entries.end();) {
        if (std::find(ids.begin(), ids.end(), it->second.textureId) != ids.end()) {
            _decode->lru.erase(it->second.lruIt);
            it = _decode->entries.erase(it);
        } else {
            ++it;
        }
    }
    // Release outside lock
    if (_renderer) {
        for (void* handle : handles) {
            if (handle) _renderer->ReleaseTexture(handle);
        }
    }
    return result;
}

void TextureRegistry::Clear() {
    std::unordered_map<std::string, TextureEntry> texturesToRelease;

    {
        std::lock_guard<std::mutex> lock(_mutex);
        texturesToRelease = std::move(_textures);
        _textures.clear();
        _membershipGeneration.fetch_add(1, std::memory_order_relaxed);
    }

    // Release outside lock
    if (_renderer) {
        for (auto& pair : texturesToRelease) {
            if (pair.second.texture) {
                _renderer->ReleaseTexture(pair.second.texture);
            }
        }
    }
}

bool TextureRegistry::Resolve(const std::vector<Input>& inputIds, std::vector<void*>& textures,
                              std::vector<std::pair<int, int>>& sizes) const {
    textures.reserve(inputIds.size());
    sizes.reserve(inputIds.size());
    std::lock_guard<std::mutex> lock(_mutex);
    for (const auto& in : inputIds) {
        auto it = _textures.find(in.id);
        if (it == _textures.end() && !in.optional) return false;
        const bool found = it != _textures.end();
        textures.push_back(found ? it->second.texture : nullptr);
        sizes.emplace_back(found ? it->second.width : 0, found ? it->second.height : 0);
    }
    return true;
}

std::string TextureRegistry::MakeTexture(const std::vector<Input>& inputIds, const MakeOp& op) {
    if (!_renderer) return "";
    std::vector<void*> textures;
    std::vector<std::pair<int, int>> sizes;
    if (!Resolve(inputIds, textures, sizes)) return "";
    int width = 0, height = 0;
    if (!sizes.empty()) std::tie(width, height) = sizes[0];
    void* result = op(*_renderer, Inputs{textures, sizes}, width, height);
    if (!result) return "";
    return RegisterTexture(result, width, height);
}

bool TextureRegistry::WriteTexture(const std::string& destId, const std::vector<Input>& inputIds,
                                   const WriteOp& op) {
    if (!_renderer) return false;
    void* dest = WriteTarget(destId);
    if (!dest) return false;
    std::vector<void*> textures;
    std::vector<std::pair<int, int>> sizes;
    if (!Resolve(inputIds, textures, sizes)) return false;
    return op(*_renderer, dest, Inputs{textures, sizes});
}

std::string TextureRegistry::CompositeLayers(const std::vector<LayerInput>& layers,
                                              int width, int height,
                                              const std::string& destTextureId,
                                              const IRenderer::CompositeRegion* region) {
    if (!_renderer) return "";
    if (layers.empty()) return "";
    if (width <= 0 || height <= 0) return "";

    // Region requires in-place mode (we can't leave "untouched" pixels
    // in a freshly-allocated texture — the caller has nothing meaningful
    // outside the region in that case). Reject up front.
    if (region && destTextureId.empty()) return "";

    // Resolve every input's textureId to a raw void* via the registry.
    // Bail out if any id is unknown — the renderer would reject the
    // call anyway, and surfacing the failure here gives callers a
    // chance to fall back without paying the dispatch cost.
    std::vector<IRenderer::LayerCompositeInput> resolved(layers.size());
    for (size_t i = 0; i < layers.size(); ++i) {
        void* tex = GetTexture(layers[i].textureId);
        if (!tex) return "";
        resolved[i].texture      = tex;
        resolved[i].opacity      = layers[i].opacity;
        resolved[i].blendMode    = layers[i].blendMode;
        resolved[i].clippingMask = layers[i].clippingMask;
        resolved[i].clipBaseIdx  = layers[i].clipBaseIdx;
    }

    // In-place mode: resolve destTextureId and pass through. Renderer
    // writes into the existing texture; no new id is registered.
    if (!destTextureId.empty()) {
        void* dest = WriteTarget(destTextureId);
        if (!dest) return "";
        void* result = _renderer->CompositeLayers(resolved.data(),
                                                  static_cast<int>(resolved.size()),
                                                  width, height, dest, region);
        if (!result) return "";
        return destTextureId;
    }

    // Allocate mode: renderer returns a fresh texture; register it and
    // return its new id. (Region disallowed here per the early bail above.)
    void* result = _renderer->CompositeLayers(resolved.data(),
                                              static_cast<int>(resolved.size()),
                                              width, height, /* dest */ nullptr,
                                              /* region */ nullptr);
    if (!result) return "";
    return RegisterTexture(result, width, height);
}

void TextureRegistry::BlitTexture(const std::string& destId, const std::string& srcId,
                                    int dstX, int dstY, int srcX, int srcY, int w, int h,
                                    int blendMode, float opacity) {
    if (!_renderer) return;
    void* dest = WriteTarget(destId);
    void* src = GetTexture(srcId);
    if (!dest || !src) return;
    _renderer->BlitTexture(dest, src, dstX, dstY, srcX, srcY, w, h, blendMode, opacity);
}

void TextureRegistry::BlitTextureRects(const std::string& destId, const std::string& srcId,
                                       const std::vector<IRenderer::BlitRect>& rects,
                                       int blendMode, float opacity) {
    if (!_renderer || rects.empty()) return;
    void* dest = WriteTarget(destId);
    void* src = GetTexture(srcId);
    if (!dest || !src) return;
    _renderer->BlitTextureRects(dest, src, rects.data(), static_cast<int>(rects.size()),
                                blendMode, opacity);
}

void TextureRegistry::BlitTextureMasked(const std::string& destId, const std::string& srcId,
                                          const std::string& maskId,
                                          int dstX, int dstY, int srcX, int srcY, int w, int h,
                                          int blendMode, float opacity) {
    if (!_renderer) return;
    void* dest = WriteTarget(destId);
    void* src = GetTexture(srcId);
    void* mask = GetTexture(maskId);
    if (!dest || !src || !mask) return;
    _renderer->BlitTextureMasked(dest, src, mask, dstX, dstY, srcX, srcY, w, h, blendMode, opacity);
}

void TextureRegistry::BlitTextureAffine(const std::string& destId, const std::string& srcId,
                                          int dstX, int dstY, int dstW, int dstH,
                                          float scaleX, float scaleY, float rotation,
                                          int blendMode, float opacity) {
    if (!_renderer) return;
    void* dest = WriteTarget(destId);
    void* src = GetTexture(srcId);
    if (!dest || !src) return;
    _renderer->BlitTextureAffine(dest, src, dstX, dstY, dstW, dstH, scaleX, scaleY, rotation, blendMode, opacity);
}

bool TextureRegistry::BlitTextureAffineClipped(const std::string& destId, const std::string& srcId, const std::string& clipId,
                                                 int dstX, int dstY, int dstW, int dstH,
                                                 float scaleX, float scaleY, float rotation,
                                                 int blendMode, float opacity) {
    if (!_renderer) return false;
    void* dest = WriteTarget(destId);
    void* src = GetTexture(srcId);
    void* clip = GetTexture(clipId);
    if (!dest || !src || !clip) return false;
    return _renderer->BlitTextureAffineClipped(dest, src, clip, dstX, dstY, dstW, dstH, scaleX, scaleY, rotation, blendMode, opacity);
}

void TextureRegistry::DrawCanvas2D(const std::string& destId, int width, int height,
                                     float pixelRatio,
                                     const double* ops, size_t opCount,
                                     const std::vector<std::string>& srcIds) {
    if (!_renderer || !ops || opCount == 0) return;
    void* dest = WriteTarget(destId);
    if (!dest) return;
    // Resolve DRAW_IMAGE source ids to bitmaps (unresolved -> nullptr; the
    // renderer skips a null ref index).
    std::vector<void*> srcTextures;
    srcTextures.reserve(srcIds.size());
    for (const std::string& id : srcIds) srcTextures.push_back(GetTexture(id));
    _renderer->DrawCanvas2D(dest, width, height, pixelRatio, ops, opCount,
                            srcTextures.data(), srcTextures.size());
}

std::string TextureRegistry::CreateTextureFromRGBABytes(const uint8_t* data, int width, int height) {
    if (!_renderer || !data || width <= 0 || height <= 0) return "";
    void* texture = _renderer->CreateTextureFromRGBABytes(data, width, height);
    if (!texture) return "";
    return RegisterTexture(texture, width, height);
}

bool TextureRegistry::ProbeImageSize(const std::string& path, int& outWidth, int& outHeight) const {
    outWidth = outHeight = 0;
    return _renderer && !path.empty() && _renderer->ProbeImageSize(path, outWidth, outHeight);
}

std::string TextureRegistry::LoadImageFromFile(const std::string& path, int& outWidth, int& outHeight) {
    outWidth = 0;
    outHeight = 0;

    if (!_renderer || path.empty()) {
        return "";
    }

    void* texture = _renderer->LoadImageFromFile(path);
    if (!texture) {
        return "";
    }

    Size size = _renderer->GetTextureSize(texture);
    outWidth = static_cast<int>(size.width);
    outHeight = static_cast<int>(size.height);

    std::string id = RegisterTexture(texture, outWidth, outHeight);
    if (!id.empty()) {
        std::lock_guard<std::mutex> lock(_mutex);
        auto it = _textures.find(id);
        if (it != _textures.end()) it->second.sourcePath = path;
    }
    return id;
}

std::string TextureRegistry::LoadImageFromData(const uint8_t* data, size_t length, int& outWidth, int& outHeight) {
    outWidth = 0;
    outHeight = 0;

    if (!_renderer || !data || length == 0) {
        return "";
    }

    void* texture = _renderer->LoadImageFromData(data, length);
    if (!texture) {
        return "";
    }

    Size size = _renderer->GetTextureSize(texture);
    outWidth = static_cast<int>(size.width);
    outHeight = static_cast<int>(size.height);

    return RegisterTexture(texture, outWidth, outHeight);
}

DecodedImage TextureRegistry::DecodeImageFromData(const uint8_t* data, size_t length) const {
    if (!_renderer || !data || length == 0) return {};
    DecodedImage img = _renderer->DecodeImageFromData(data, length);
    if (img.valid() && _renderer->DecodesToBGRA()) {
        for (size_t i = 0; i + 3 < img.pixels.size(); i += 4) std::swap(img.pixels[i], img.pixels[i + 2]);
    }
    return img;
}

std::vector<TextureRegistry::AnimatedTextureFrame> TextureRegistry::LoadAnimatedImageFromData(
        const uint8_t* data, size_t length, int maxFrames, int& outWidth, int& outHeight) {
    outWidth = 0;
    outHeight = 0;
    std::vector<AnimatedTextureFrame> result;
    if (!_renderer || !data || length == 0) return result;

    auto decoded = _renderer->DecodeAnimatedImageFrames(data, length, maxFrames);
    for (auto& frame : decoded) {
        void* texture = _renderer->UploadTexture(frame.image);
        if (!texture) continue;
        if (outWidth == 0) {
            outWidth = frame.image.width;
            outHeight = frame.image.height;
        }
        result.push_back({ RegisterTexture(texture, frame.image.width, frame.image.height), frame.delayMs });
    }
    return result;
}

void TextureRegistry::InsertDecodeCacheEntry(const std::string& key, const std::string& textureId,
                                             int width, int height) {
    // Main thread only. Adopts the caller's single reference (a fresh
    // RegisterTexture result, refCount == 1) as the cache's own hold.
    _decode->lru.push_front(key);
    DecodeCache::Entry entry;
    entry.textureId = textureId;
    entry.width = width;
    entry.height = height;
    entry.lruIt = _decode->lru.begin();
    _decode->entries[key] = std::move(entry);

    // Evict from the LRU tail until back under the cap, releasing each
    // evicted entry's hold (refcount may keep the texture alive for nodes
    // still referencing it; it only frees once nothing holds it).
    while (_decode->entries.size() > DecodeCache::kMaxEntries && !_decode->lru.empty()) {
        const std::string evictKey = _decode->lru.back();
        _decode->lru.pop_back();
        auto it = _decode->entries.find(evictKey);
        if (it != _decode->entries.end()) {
            ReleaseTexture(it->second.textureId);
            _decode->entries.erase(it);
        }
    }
}

void TextureRegistry::TrimIdleDecodes() {
    uint64_t idleBytes = 0;
    std::vector<std::string> over;   // cache keys, most recent first
    {
        std::lock_guard<std::mutex> lock(_mutex);
        for (const std::string& key : _decode->lru) {
            const DecodeCache::Entry& entry = _decode->entries.at(key);
            auto it = _textures.find(entry.textureId);
            if (it == _textures.end() || it->second.refCount != 1) continue;
            // 4 bytes a pixel, and a third more for the mips an upload makes.
            idleBytes += static_cast<uint64_t>(entry.width) * static_cast<uint64_t>(entry.height) * 16 / 3;
            if (idleBytes > DecodeCache::kMaxIdleBytes) over.push_back(key);
        }
    }
    for (const std::string& key : over) {
        auto it = _decode->entries.find(key);
        ReleaseTexture(it->second.textureId);
        _decode->lru.erase(it->second.lruIt);
        _decode->entries.erase(it);
    }
}

// FNV-1a 64 over the encoded bytes: a few ms for a multi-MB PNG, and with the
// asset name in front a collision would need the same name too.
static std::string DecodeContentKey(const std::string& name, const std::vector<uint8_t>& data) {
    uint64_t h = 1469598103934665603ull;
    for (uint8_t b : data) {
        h ^= b;
        h *= 1099511628211ull;
    }
    char hex[17];
    std::snprintf(hex, sizeof(hex), "%016llx", static_cast<unsigned long long>(h));
    return name + "#" + std::to_string(data.size()) + ":" + hex;
}

void TextureRegistry::LoadImageFromDataAsyncCached(
    const std::string& assetKey,
    std::vector<uint8_t> data,
    TaskQueue& taskQueue,
    std::function<void(const std::string&, int, int)> onDone) {

    if (assetKey.empty()) {
        // Uncached one-shot decode (no key to dedup on).
        IRenderer* renderer = _renderer;
        taskQueue.Submit<DecodedImage>(
            [renderer, data = std::move(data)]() -> DecodedImage {
                if (!renderer) return DecodedImage{};
                return renderer->DecodeImageFromData(data.data(), data.size());
            },
            [this, onDone = std::move(onDone)](DecodedImage decoded) {
                std::string textureId;
                int w = 0, h = 0;
                if (decoded.valid() && _renderer) {
                    void* texture = _renderer->UploadTexture(decoded);
                    if (texture) {
                        w = decoded.width;
                        h = decoded.height;
                        textureId = RegisterTexture(texture, w, h);  // caller owns this ref
                    }
                }
                onDone(textureId, w, h);
            },
            nullptr,
            "image-decode-async");
        return;
    }

    // The asset's name plus its bytes (#753): see the header. Hashed before
    // the call: argument order is unspecified, and a compiler may build the
    // lambda (which moves `data`) first. On Windows every load of a name then
    // hashed nothing and got the image decoded before a re-save.
    const std::string cacheKey = DecodeContentKey(assetKey, data);
    LoadImageAsyncCached(cacheKey,
                         [data = std::move(data)]() mutable { return std::move(data); },
                         taskQueue, std::move(onDone));
}

void TextureRegistry::LoadImageAsyncCached(
    const std::string& cacheKey,
    std::function<std::vector<uint8_t>()> read,
    TaskQueue& taskQueue,
    std::function<void(const std::string&, int, int)> onDone) {

    // Decode-cache hit → deliver this frame with no decode. Bump to MRU and
    // hand the caller its own retained reference.
    auto cit = _decode->entries.find(cacheKey);
    if (cit != _decode->entries.end()) {
        RetainTexture(cit->second.textureId);
        _decode->lru.erase(cit->second.lruIt);
        _decode->lru.push_front(cacheKey);
        cit->second.lruIt = _decode->lru.begin();
        onDone(cit->second.textureId, cit->second.width, cit->second.height);
        return;
    }

    // A decode for this key is already running → coalesce onto it (B12: the
    // same asset is never decoded twice, even concurrently).
    auto fit = _decode->inFlight.find(cacheKey);
    if (fit != _decode->inFlight.end()) {
        fit->second.push_back(std::move(onDone));
        return;
    }

    // Miss → become the in-flight leader for this key and decode.
    _decode->inFlight[cacheKey].push_back(std::move(onDone));

    IRenderer* renderer = _renderer;
    taskQueue.Submit<DecodedImage>(
        // Worker thread — fetch, then decode (DecodeImageFromData is thread-safe).
        [renderer, read = std::move(read)]() -> DecodedImage {
            if (!renderer) return DecodedImage{};
            const std::vector<uint8_t> data = read();
            if (data.empty()) return DecodedImage{};
            return renderer->DecodeImageFromData(data.data(), data.size());
        },
        // Main thread — upload, register, cache, then deliver to all waiters.
        [this, cacheKey](DecodedImage decoded) {
            std::string textureId;
            int w = 0, h = 0;
            if (decoded.valid() && _renderer) {
                void* texture = _renderer->UploadTexture(decoded);
                if (texture) {
                    w = decoded.width;
                    h = decoded.height;
                    textureId = RegisterTexture(texture, w, h);  // refCount == 1
                }
            }

            std::vector<DecodeCache::DoneFn> waiters;
            auto wit = _decode->inFlight.find(cacheKey);
            if (wit != _decode->inFlight.end()) {
                waiters = std::move(wit->second);
                _decode->inFlight.erase(wit);
            }

            if (!textureId.empty()) {
                // Cache adopts the fresh registration's ref as its hold; each
                // waiter then gets its own independent owned reference.
                InsertDecodeCacheEntry(cacheKey, textureId, w, h);
                for (size_t i = 0; i < waiters.size(); ++i) {
                    RetainTexture(textureId);
                }
            }
            for (auto& cb : waiters) {
                cb(textureId, w, h);
            }
        },
        nullptr,
        "image-decode-async");
}

void TextureRegistry::LoadImageAsync(
    std::function<std::vector<uint8_t>()> read,
    TaskQueue& taskQueue,
    std::function<void(const std::string&, int, int)> onDone) {
    IRenderer* renderer = _renderer;
    taskQueue.Submit<DecodedImage>(
        [renderer, read = std::move(read)]() -> DecodedImage {
            if (!renderer) return DecodedImage{};
            const std::vector<uint8_t> data = read();
            if (data.empty()) return DecodedImage{};
            return renderer->DecodeImageFromData(data.data(), data.size());
        },
        [this, onDone = std::move(onDone)](DecodedImage decoded) {
            std::string textureId;
            int w = 0, h = 0;
            if (decoded.valid() && _renderer) {
                void* texture = _renderer->UploadTexture(decoded);
                if (texture) {
                    w = decoded.width;
                    h = decoded.height;
                    textureId = RegisterTexture(texture, w, h);  // the caller's
                }
            }
            onDone(textureId, w, h);
        },
        nullptr,
        "image-decode-async");
}

bool TextureRegistry::ApplyChannelSplit(const std::string& textureId,
                                        std::string& rOut, std::string& gOut, std::string& bOut, std::string& aOut) {
    if (!_renderer) return false;

    void* inputTexture = GetTexture(textureId);
    if (!inputTexture) return false;

    void* texR = nullptr;
    void* texG = nullptr;
    void* texB = nullptr;
    void* texA = nullptr;

    bool ok = _renderer->ApplyChannelSplit(inputTexture, texR, texG, texB, texA);
    if (!ok || !texR || !texG || !texB || !texA) {
        if (texR) _renderer->ReleaseTexture(texR);
        if (texG) _renderer->ReleaseTexture(texG);
        if (texB) _renderer->ReleaseTexture(texB);
        if (texA) _renderer->ReleaseTexture(texA);
        return false;
    }

    int width = 0, height = 0;
    GetTextureInfo(textureId, width, height);

    rOut = RegisterTexture(texR, width, height);
    gOut = RegisterTexture(texG, width, height);
    bOut = RegisterTexture(texB, width, height);
    aOut = RegisterTexture(texA, width, height);
    return true;
}

bool TextureRegistry::ApplyScatter(const std::string& stampTextureId,
                                    int outWidth, int outHeight,
                                    const float* instanceData, int instanceCount,
                                    const Color& bgColor, int blendMode,
                                    bool wrap, const std::string& maskTextureId,
                                    const std::string& angleTextureId, int angleMode, float angleTurn,
                                    int atlasCols, int atlasRows, const ScatterPlace& place,
                                    std::string& imageIdOut, std::string& idIdOut) {
    if (!_renderer) return false;

    void* stampTex = GetTexture(stampTextureId);
    if (!stampTex) return false;
    void* maskTex = nullptr;
    if (!maskTextureId.empty()) {
        maskTex = GetTexture(maskTextureId);
        if (!maskTex) return false;
    }
    ScatterAngleMap angle;
    if (!angleTextureId.empty() && angleMode != 0) {
        angle.texture = GetTexture(angleTextureId);
        if (!angle.texture) return false;
        angle.mode = angleMode;
        angle.turn = angleTurn;
    }
    ScatterAtlas atlas;
    atlas.cols = std::max(1, atlasCols);
    atlas.rows = std::max(1, atlasRows);

    void* imageTexture = nullptr;
    void* idTexture    = nullptr;

    bool ok = _renderer->ApplyScatter(
        stampTex, outWidth, outHeight,
        instanceData, instanceCount,
        bgColor, blendMode, wrap, maskTex, angle, atlas, place,
        &imageTexture, &idTexture
    );

    if (!ok || !imageTexture || !idTexture) {
        if (imageTexture) _renderer->ReleaseTexture(imageTexture);
        if (idTexture)    _renderer->ReleaseTexture(idTexture);
        return false;
    }

    imageIdOut = RegisterTexture(imageTexture, outWidth, outHeight);
    idIdOut    = RegisterTexture(idTexture,    outWidth, outHeight);
    return true;
}

bool TextureRegistry::ApplyParticles(int outWidth, int outHeight,
                                      const float* particleData, int particleCount,
                                      int shapeType, const Color& color, const Color& bgColor,
                                      int blendMode,
                                      std::string& imageIdOut, std::string& idIdOut) {
    if (!_renderer) return false;

    void* imageTexture = nullptr;
    void* idTexture    = nullptr;
    bool ok = _renderer->ApplyParticles(
        outWidth, outHeight, particleData, particleCount,
        shapeType, color, bgColor, blendMode,
        &imageTexture, &idTexture
    );
    if (!ok || !imageTexture || !idTexture) {
        if (imageTexture) _renderer->ReleaseTexture(imageTexture);
        if (idTexture)    _renderer->ReleaseTexture(idTexture);
        return false;
    }
    imageIdOut = RegisterTexture(imageTexture, outWidth, outHeight);
    idIdOut    = RegisterTexture(idTexture,    outWidth, outHeight);
    return true;
}

std::string TextureRegistry::CreateBlankTexture(int width, int height, float r, float g, float b, float a) {
    if (!_renderer) {
        return "";
    }

    void* texture = _renderer->CreateBlankTexture(width, height, r, g, b, a);
    if (!texture) {
        return "";
    }

    return RegisterTexture(texture, width, height);
}

std::string TextureRegistry::CreateBlankTextureF16(int width, int height, float r, float g, float b, float a) {
    if (!_renderer) {
        return "";
    }

    void* texture = _renderer->CreateBlankTextureF16(width, height, r, g, b, a);
    if (!texture) {
        return "";
    }

    return RegisterTexture(texture, width, height);
}


std::string TextureRegistry::CopyTexture(const std::string& textureId) {
    if (!_renderer) {
        return "";
    }

    void* srcTexture = GetTexture(textureId);
    if (!srcTexture) {
        return "";
    }

    void* copyTexture = _renderer->CopyTexture(srcTexture);
    if (!copyTexture) {
        return "";
    }

    int width = 0, height = 0;
    GetTextureInfo(textureId, width, height);

    return RegisterTexture(copyTexture, width, height);
}

void TextureRegistry::ClearTexture(const std::string& textureId, float r, float g, float b, float a) {
    if (!_renderer) {
        return;
    }

    void* texture = WriteTarget(textureId);
    if (!texture) {
        return;
    }

    _renderer->ClearTexture(texture, r, g, b, a);
}

bool TextureRegistry::ComputeKeyStats(const std::string& textureId,
                                      std::vector<IRenderer::KeyStatsEntry>& outStats) {
    if (!_renderer) return false;

    void* texture = GetTexture(textureId);
    if (!texture) return false;

    int width = 0, height = 0;
    GetTextureInfo(textureId, width, height);
    if (width <= 0 || height <= 0) return false;

    return _renderer->ComputeKeyStats(texture, width, height, outStats);
}

bool TextureRegistry::ComputeHistogram(const std::string& textureId, int channel,
                                       std::vector<uint32_t>& outBins) {
    if (!_renderer) return false;

    void* texture = GetTexture(textureId);
    if (!texture) return false;

    int width = 0, height = 0;
    GetTextureInfo(textureId, width, height);
    if (width <= 0 || height <= 0) return false;

    return _renderer->ComputeHistogram(texture, width, height, channel, outBins);
}

static std::string HistogramRequestId(const std::string& owner, const std::string& key) {
    return owner + '\x1f' + key;
}

void TextureRegistry::SetHistogramSink(const std::string& owner, HistogramSink sink) {
    if (sink) _histogramSinks[owner] = std::move(sink);
    else _histogramSinks.erase(owner);
}

uint64_t TextureRegistry::BeginHistogramPass(const std::string& textureId, int channel) {
    void* texture = _renderer ? GetTexture(textureId) : nullptr;
    int width = 0, height = 0;
    if (!texture || !GetTextureInfo(textureId, width, height) || width <= 0 || height <= 0) return 0;
    const uint64_t ticket = _renderer->BeginHistogram(texture, width, height, channel);
    if (ticket != 0) ++_histogramPassesBegun;
    return ticket;
}

void TextureRegistry::RequestHistogram(const std::string& owner, const std::string& key,
                                       const std::string& textureId, int channel) {
    const std::string id = HistogramRequestId(owner, key);
    auto it = _histogramRequests.find(id);
    std::vector<uint32_t> finished;
    if (it != _histogramRequests.end() && it->second.ticket != 0 && _renderer &&
        _renderer->PollHistogram(it->second.ticket, finished) == IRenderer::ReadbackState::Pending) {
        // Its pass is in flight: this one waits for it, unencoded. A pass
        // already done (Metal's Begin waits, #1308) is superseded at once
        // instead, as the synchronous read was, not a frame later.
        it->second.hasNext = true;
        it->second.nextTextureId = textureId;
        it->second.nextChannel = channel;
        return;
    }
    HistogramRequest req;
    req.owner = owner;
    req.key = key;
    req.textureId = textureId;
    req.ticket = BeginHistogramPass(textureId, channel);
    _histogramRequests[id] = std::move(req);
}

void TextureRegistry::CancelHistogram(const std::string& owner, const std::string& key) {
    auto it = _histogramRequests.find(HistogramRequestId(owner, key));
    if (it == _histogramRequests.end()) return;
    if (it->second.ticket != 0 && _renderer) _renderer->CancelHistogram(it->second.ticket);
    _histogramRequests.erase(it);
}

void TextureRegistry::ReleaseHistogramOwner(const std::string& owner) {
    for (auto it = _histogramRequests.begin(); it != _histogramRequests.end();) {
        if (it->second.owner != owner) { ++it; continue; }
        if (it->second.ticket != 0 && _renderer) _renderer->CancelHistogram(it->second.ticket);
        it = _histogramRequests.erase(it);
    }
    _histogramSinks.erase(owner);
}

void TextureRegistry::TickHistograms() {
    if (_histogramRequests.empty()) return;
    // Collected first: a sink may request or cancel.
    std::unordered_map<std::string, std::vector<HistogramLanding>> landed;
    for (auto it = _histogramRequests.begin(); it != _histogramRequests.end();) {
        HistogramRequest& req = it->second;
        HistogramLanding landing;
        const IRenderer::ReadbackState st = req.ticket != 0 && _renderer
            ? _renderer->PollHistogram(req.ticket, landing.bins)
            : IRenderer::ReadbackState::Failed;
        if (st == IRenderer::ReadbackState::Pending) { ++it; continue; }
        if (req.hasNext) {
            // A newer request waited on this pass: its result is not the
            // latest, so it is dropped, and the newer one is encoded now.
            req.hasNext = false;
            req.textureId = std::move(req.nextTextureId);
            req.nextTextureId.clear();
            req.ticket = BeginHistogramPass(req.textureId, req.nextChannel);
            ++it;
            continue;
        }
        // Released while in flight: nothing shows it any more.
        if (HasTexture(req.textureId)) {
            landing.ok = st == IRenderer::ReadbackState::Ready && landing.bins.size() == 256;
            if (!landing.ok) landing.bins.clear();
            landing.key = std::move(req.key);
            landed[req.owner].push_back(std::move(landing));
        }
        it = _histogramRequests.erase(it);
    }
    for (auto& [owner, list] : landed) {
        auto sink = _histogramSinks.find(owner);
        if (sink == _histogramSinks.end() || !sink->second) continue;
        HistogramSink call = sink->second;   // the sink may replace itself
        call(list);
    }
}

bool TextureRegistry::HasPendingHistograms() const {
    return !_histogramRequests.empty();
}

std::vector<TextureRegistry::PaletteColor> TextureRegistry::ExtractColorPalette(
    const std::string& textureId, int downsampleSize, int k,
    bool ignoreTransparent, int sortMode)
{
    if (!_renderer) return {};

    void* texture = GetTexture(textureId);
    if (!texture) return {};

    // GPU: resize + readback in one submission
    int totalPixels = downsampleSize * downsampleSize;
    std::vector<uint8_t> pixels(totalPixels * 4);

    bool ok = _renderer->ResizeAndReadTexture(texture, downsampleSize, downsampleSize, pixels.data());
    if (!ok) return {};
    return PaletteFromPixels(pixels.data(), totalPixels, k, ignoreTransparent, sortMode);
}

std::vector<TextureRegistry::PaletteColor> TextureRegistry::PaletteFromPixels(
    const uint8_t* rgba, int pixelCount, int k, bool ignoreTransparent, int sortMode)
{
    // k-means in OKLCH space
    auto results = magerie::extractColorPalette(
        rgba, pixelCount, k, pixelCount,
        ignoreTransparent, static_cast<magerie::PaletteSortMode>(sortMode)
    );
    std::vector<PaletteColor> out;
    out.reserve(results.size());
    for (const auto& c : results) {
        out.push_back({ c.r, c.g, c.b, c.a, c.weight, c.lightness, c.chroma, c.hue });
    }
    return out;
}

void TextureRegistry::RequestDownsample(const std::string& textureId, int size, DownsampleDone done) {
    std::vector<uint8_t> pixels;
    void* texture = _renderer && size > 0 ? GetTexture(textureId) : nullptr;
    if (!texture) {
        done(false, pixels);
        return;
    }
    // The same kernel and sampler as ResizeAndReadTexture's resize, so an
    // 8-bit source gives the same bytes; only the wait is gone.
    void* resized = _renderer->ResizeTexture(texture, size, size);
    if (resized && QueueReadback(resized, size, size, done)) return;
    if (resized) _renderer->ReleaseTexture(resized);
    pixels.resize(static_cast<size_t>(size) * static_cast<size_t>(size) * 4);
    const bool ok = _renderer->ResizeAndReadTexture(texture, size, size, pixels.data());
    if (!ok) pixels.clear();
    done(ok, pixels);
}

bool TextureRegistry::QueueReadback(void* texture, int width, int height, DownsampleDone& done) {
    const uint64_t ticket = _renderer->BeginReadback(texture, width, height);
    if (ticket == 0) return false;
    ReadbackDone packed = [width, height, done = std::move(done)](IRenderer::ReadbackState st,
                                                                    const IRenderer::ReadbackView& view) {
        std::vector<uint8_t> pixels;
        const bool ok = st == IRenderer::ReadbackState::Ready && view.width == width && view.height == height;
        if (ok) {
            pixels.resize(static_cast<size_t>(width) * static_cast<size_t>(height) * 4);
            CopyReadbackToRGBA(view, pixels.data());
        }
        done(ok, pixels);
    };
    _readbacks.push_back({ ticket, std::move(packed), texture });
    return true;
}

void TextureRegistry::ApplyKeyRegions(const std::string& textureId, int mode, uint32_t gradientSeed, bool wait,
                                      KeyRegionsDone done) {
    void* verdict = nullptr;
    const std::string id = MakeTexture({ textureId }, [&](IRenderer& gpu, Inputs tex, int&, int&) {
        return gpu.ApplyKeyRegions(tex[0], mode, gradientSeed, &verdict);
    });
    if (id.empty() || !verdict) {
        if (verdict) _renderer->ReleaseTexture(verdict);
        if (!id.empty()) ReleaseTexture(id);
        done("", false);
        return;
    }
    // The verdict's R is 1 when the regions overflowed: then the output is
    // wrong, and nobody gets it.
    DownsampleDone settle = [this, id, done = std::move(done)](bool ok, std::vector<uint8_t>& rgba) {
        const bool overflow = ok && rgba.size() >= 4 && rgba[0] >= 128;
        if (!ok || overflow) {
            ReleaseTexture(id);
            done("", overflow);
            return;
        }
        done(id, false);
    };
    if (!wait && QueueReadback(verdict, 1, 1, settle)) return;
    std::vector<uint8_t> rgba(4);
    const bool ok = _renderer->ReadTextureData(verdict, 1, 1, rgba.data());
    _renderer->ReleaseTexture(verdict);
    settle(ok, rgba);
}

bool TextureRegistry::CreateSDFShapeTexture(int width, int height, int shapeType,
                                              float size, float edgeBand, float rotation,
                                              float offsetX, float offsetY,
                                              float paramA, float paramB, float paramC, float paramD,
                                              const Color& fillColor, const Color& edgeColor, const Color& bgColor,
                                              std::string& sdfIdOut, std::string& imageIdOut,
                                              bool float32, bool stretch) {
    if (!_renderer) {
        return false;
    }

    void* sdfTexture = nullptr;
    void* imageTexture = nullptr;

    bool ok = _renderer->GenerateSDFShapeTexture(
        width, height, shapeType, size, edgeBand, rotation,
        offsetX, offsetY,
        paramA, paramB, paramC, paramD,
        fillColor, edgeColor, bgColor,
        &sdfTexture, &imageTexture, float32, stretch
    );

    if (!ok || !sdfTexture || !imageTexture) {
        if (sdfTexture) _renderer->ReleaseTexture(sdfTexture);
        if (imageTexture) _renderer->ReleaseTexture(imageTexture);
        return false;
    }

    sdfIdOut = RegisterTexture(sdfTexture, width, height);
    imageIdOut = RegisterTexture(imageTexture, width, height);
    return true;
}

TextureRegistry::ShaderCompileResult TextureRegistry::CompileAndRunShader(
    const std::string& source,
    const std::string& inputTextureId,
    int width, int height,
    float paramX, float paramY, float paramZ, float paramW,
    const std::vector<std::string>& additionalTextureIds,
    const std::vector<float>& userUniforms,
    IRenderer::ShaderOutputFormat outputFormat) {

    if (!_renderer) {
        return { "", "Renderer not available" };
    }

    // Input texture is optional (generators don't need one)
    void* inputTexture = nullptr;
    if (!inputTextureId.empty()) {
        inputTexture = GetTexture(inputTextureId);
        if (!inputTexture) {
            return { "", "Input texture not found" };
        }
    }

    // Resolve additional texture IDs to native handles
    std::vector<void*> additionalTextures;
    for (const auto& id : additionalTextureIds) {
        if (id.empty()) {
            additionalTextures.push_back(nullptr);
        } else {
            void* tex = GetTexture(id);
            if (!tex) {
                return { "", "Additional texture '" + id + "' not found" };
            }
            additionalTextures.push_back(tex);
        }
    }

    auto result = _renderer->CompileAndRunShader(
        source, inputTexture, width, height,
        paramX, paramY, paramZ, paramW,
        additionalTextures, userUniforms, outputFormat
    );

    if (!result.texture) {
        return { "", result.error };
    }

    return { RegisterTexture(result.texture, width, height), "" };
}

} // namespace magerie
