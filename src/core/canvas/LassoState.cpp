#include "canvas/LassoState.h"
#include "canvas/Canvas.h"
#include "renderer/TextureRegistry.h"
#include <algorithm>
#include <unordered_map>

namespace magerie {

struct LassoState::Impl {
    TextureRegistry* textureRegistry = nullptr;

    std::vector<LassoOp>           ops;
    std::vector<LassoClipPolygon>  clipPolygons;
    uint64_t                       version  = 0;

    // Per-canvas mask cache. Key combines canvasId, the LassoState
    // version, and the canvas's transform-hash so any change to
    // either side invalidates the entry. Value is the GPU texture
    // id (registry refcount held by this entry).
    struct CacheKey {
        std::string canvasId;
        uint64_t    version;
        std::string transformHash;

        bool operator==(const CacheKey& other) const {
            return version == other.version
                && canvasId == other.canvasId
                && transformHash == other.transformHash;
        }
    };
    struct CacheKeyHash {
        size_t operator()(const CacheKey& k) const noexcept {
            size_t h1 = std::hash<std::string>{}(k.canvasId);
            size_t h2 = std::hash<uint64_t>{}(k.version);
            size_t h3 = std::hash<std::string>{}(k.transformHash);
            return h1 ^ (h2 * 0x9e3779b97f4a7c15ULL) ^ (h3 << 1);
        }
    };
    std::unordered_map<CacheKey, std::string, CacheKeyHash> maskCache;
};

LassoState::LassoState(TextureRegistry& textureRegistry)
    : _impl(std::make_unique<Impl>()) {
    _impl->textureRegistry = &textureRegistry;
}

LassoState::~LassoState() {
    if (_impl && _impl->textureRegistry) {
        for (auto& kv : _impl->maskCache) {
            if (!kv.second.empty()) {
                _impl->textureRegistry->ReleaseTexture(kv.second);
            }
        }
    }
}

uint64_t LassoState::Version() const { return _impl ? _impl->version : 0; }
size_t   LassoState::OpCount() const { return _impl ? _impl->ops.size() : 0; }
bool     LassoState::IsEmpty() const { return !_impl || _impl->ops.empty(); }

void LassoState::ApplyOp(LassoOpType type,
                         const std::vector<float>& polygonX,
                         const std::vector<float>& polygonY) {
    if (!_impl) return;
    if (polygonX.size() < 3 || polygonY.size() < 3) return;
    if (polygonX.size() != polygonY.size()) return;
    LassoOp op;
    op.type = type;
    op.polygonX = polygonX;
    op.polygonY = polygonY;
    _impl->ops.push_back(std::move(op));
    _impl->version++;
}

void LassoState::Clear() {
    if (!_impl) return;
    if (_impl->ops.empty()) return;
    _impl->ops.clear();
    _impl->version++;
}

void LassoState::SetClipPolygons(const std::vector<LassoClipPolygon>& clipPolygons) {
    if (!_impl) return;
    // No-op if polygons are identical to what we already hold. JS-side
    // callers push on every selection / node-state change; without this,
    // the mask cache would re-rasterize even when nothing relevant moved.
    if (_impl->clipPolygons.size() == clipPolygons.size()) {
        bool identical = true;
        for (size_t i = 0; i < clipPolygons.size(); i++) {
            if (_impl->clipPolygons[i].x != clipPolygons[i].x
                || _impl->clipPolygons[i].y != clipPolygons[i].y) {
                identical = false;
                break;
            }
        }
        if (identical) return;
    }
    _impl->clipPolygons = clipPolygons;
    _impl->version++;
}

void LassoState::Translate(float dx, float dy) {
    if (!_impl) return;
    if (dx == 0.0f && dy == 0.0f) return;
    if (_impl->ops.empty()) return;
    for (auto& op : _impl->ops) {
        for (auto& x : op.polygonX) x += dx;
        for (auto& y : op.polygonY) y += dy;
    }
    _impl->version++;
}

std::vector<LassoOp> LassoState::SnapshotOps() const {
    if (!_impl) return {};
    return _impl->ops;
}

std::string LassoState::MaskForCanvas(const Canvas& canvas,
                                      float worldOriginX, float worldOriginY,
                                      float pxPerUnit,
                                      const std::string& transformHash) {
    if (!_impl || !_impl->textureRegistry) return "";

    const Impl::CacheKey key{canvas.Id(), _impl->version, transformHash};
    auto it = _impl->maskCache.find(key);
    if (it != _impl->maskCache.end()) return it->second;

    // Cache miss: rasterize.
    const int w = static_cast<int>(canvas.Width());
    const int h = static_cast<int>(canvas.Height());
    auto bytes = LassoMask::Rasterize(
        _impl->ops, worldOriginX, worldOriginY, pxPerUnit,
        w, h, _impl->clipPolygons
    );
    if (bytes.empty()) return "";

    std::string texId = _impl->textureRegistry->MakeTexture({},
        [&](IRenderer& gpu, auto, int& outW, int& outH) -> void* {
            if (!bytes.data() || w <= 0 || h <= 0) return nullptr;
            outW = w;
            outH = h;
            return gpu.CreateTextureFromAlphaBytes(bytes.data(), w, h);
        });
    if (texId.empty()) return "";

    // One mask per canvas (#820). The version only grows, so an entry for
    // an older one can never hit again; one for another transform rarely
    // does, and re-rasterizing it is cheap next to holding a canvas-size
    // RGBA texture per selection edit for the node's whole life. A canvas
    // still bound to the dropped mask holds its own ref on it.
    InvalidateCanvasCache(canvas.Id());
    _impl->maskCache.emplace(key, texId);
    return texId;
}

void LassoState::InvalidateCanvasCache(const std::string& canvasId) {
    if (!_impl) return;
    for (auto it = _impl->maskCache.begin(); it != _impl->maskCache.end(); ) {
        if (it->first.canvasId == canvasId) {
            if (!it->second.empty() && _impl->textureRegistry) {
                _impl->textureRegistry->ReleaseTexture(it->second);
            }
            it = _impl->maskCache.erase(it);
        } else {
            ++it;
        }
    }
}

void LassoState::ClearCache() {
    if (!_impl || !_impl->textureRegistry) return;
    for (auto& kv : _impl->maskCache) {
        if (!kv.second.empty()) {
            _impl->textureRegistry->ReleaseTexture(kv.second);
        }
    }
    _impl->maskCache.clear();
}

size_t LassoState::CacheSize() const {
    return _impl ? _impl->maskCache.size() : 0;
}

} // namespace magerie
