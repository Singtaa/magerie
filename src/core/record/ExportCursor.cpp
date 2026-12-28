#include "record/ExportCursor.h"

#include "renderer/IRenderer.h"

#include <cmath>
#include <cstdio>

namespace magerie {

std::string ExportCursor::Resolve(const std::string& override, const std::string& hover, bool hasCustom) {
    const std::string& style = override.empty() ? hover : override;
    if (style.empty() || style == "default") return hasCustom ? "custom" : "default";
    return style;
}

void ExportCursor::SetCustom(const uint8_t* rgba, int width, int height, int hotX, int hotY, float scale) {
    _customGeneration++;
    if (!rgba || width <= 0 || height <= 0) {
        _custom = CursorImage();
        return;
    }
    _custom.rgba.assign(rgba, rgba + static_cast<size_t>(width) * height * 4);
    _custom.width = width;
    _custom.height = height;
    _custom.hotX = static_cast<float>(hotX);
    _custom.hotY = static_cast<float>(hotY);
    _custom.scale = scale > 0 ? scale : 1;
}

bool ExportCursor::Upload(IRenderer& renderer, const CursorImage& image, Texture* out) {
    if (image.width <= 0 || image.height <= 0 || image.rgba.size() < static_cast<size_t>(image.width) * image.height * 4) return false;
    // The renderer's textures are premultiplied.
    std::vector<uint8_t> premultiplied;
    if (!image.premultiplied) {
        premultiplied = image.rgba;
        for (size_t i = 0; i + 3 < premultiplied.size(); i += 4) {
            const unsigned a = premultiplied[i + 3];
            for (size_t c = 0; c < 3; c++) premultiplied[i + c] = static_cast<uint8_t>((premultiplied[i + c] * a + 127) / 255);
        }
    }
    void* texture = renderer.CreateTextureFromRGBABytes(image.premultiplied ? image.rgba.data() : premultiplied.data(), image.width, image.height);
    if (!texture) return false;
    if (out->texture) renderer.ReleaseTexture(out->texture);
    out->texture = texture;
    out->width = image.width;
    out->height = image.height;
    out->hotX = image.hotX;
    out->hotY = image.hotY;
    out->scale = image.scale > 0 ? image.scale : 1;
    return true;
}

void ExportCursor::Draw(IRenderer& renderer, const std::string& kind, float x, float y, float backingScale) {
    _drawn = Drawn();
    _drawn.kind = kind;
    _drawn.pointerX = x;
    _drawn.pointerY = y;
    _drawn.customGeneration = _customGeneration;
    _drawn.customWidth = _custom.width;
    if (kind == "none") return;
    const Texture* t = nullptr;
    if (kind == "custom") {
        if (_customTextureGeneration != _customGeneration || !_customTexture.texture) {
            _customTextureGeneration = _customGeneration;
            if (!Upload(renderer, _custom, &_customTexture)) {
                if (_customTexture.texture) renderer.ReleaseTexture(_customTexture.texture);
                _customTexture = Texture();
            }
        }
        if (_customTexture.texture) t = &_customTexture;
    } else {
        t = SystemTexture(renderer, kind, backingScale > 0 ? backingScale : 1);
    }
    if (!t) return;
    DrawAt(renderer, *t, x, y, backingScale, &_drawn.x, &_drawn.y, &_drawn.width, &_drawn.height);
    _drawn.drawn = true;
}

const ExportCursor::Texture* ExportCursor::SystemTexture(IRenderer& renderer, const std::string& kind, float scale) {
    char key[96];
    std::snprintf(key, sizeof(key), "%s@%.2f", kind.c_str(), scale);
    if (_dropSystemForTests) {
        _dropSystemForTests = false;
        for (auto& [k, t] : _system) {
            if (t.texture) renderer.ReleaseTexture(t.texture);
        }
        _system.clear();
        _systemMissing.clear();
    }
    auto it = _system.find(key);
    if (it != _system.end()) return &it->second;
    // Not had yet: asked again at most every kSystemRetry (the header says why).
    const auto now = std::chrono::steady_clock::now();
    auto missing = _systemMissing.find(key);
    if (missing != _systemMissing.end() && now - missing->second.askedAt < kSystemRetry) return nullptr;
    CursorImage image;
    bool had = false;
    if (_failSystemImagesForTests > 0) {
        _failSystemImagesForTests--;
    } else {
        had = _systemImages && _systemImages(kind, scale, &image);
    }
    Texture made;
    if (had && Upload(renderer, image, &made)) {
        _systemMissing.erase(key);
        return &_system.emplace(key, made).first->second;
    }
    Missing& m = _systemMissing[key];
    m.askedAt = now;
    if (!m.said) {
        m.said = true;
        std::fprintf(stderr, "[export-cursor] no image for %s (%s); asked again in %lld ms\n", key,
                     had ? "its upload failed" : "the platform gave none", static_cast<long long>(kSystemRetry.count()));
    }
    return nullptr;
}

void ExportCursor::DrawAt(IRenderer& renderer, const Texture& t, float x, float y, float backingScale, float* left, float* top, float* w,
                          float* h) {
    // In points, the hotspot at the pointer, on whole device pixels so the
    // image draws 1:1 (crisp at the backing scale).
    *w = static_cast<float>(t.width) / t.scale;
    *h = static_cast<float>(t.height) / t.scale;
    const float s = backingScale > 0 ? backingScale : 1;
    *left = std::round((x - t.hotX / t.scale) * s) / s;
    *top = std::round((y - t.hotY / t.scale) * s) / s;
    renderer.DrawTexturedQuad(Rect(*left, *top, *w, *h), t.texture, Color::White(), false, TextureFilter::Default);
}

void ExportCursor::SetDrag(const std::vector<ExternalDragImage>* images) {
    _dragGeneration++;
    for (auto& item : _dragItems) {
        if (item.texture.texture) _staleDragTextures.push_back(item.texture.texture);
    }
    _dragItems.clear();
    if (!images) return;
    for (const auto& m : *images) {
        if (m.width <= 0 || m.height <= 0 || m.w <= 0 || m.h <= 0) continue;
        DragItem item;
        item.image.rgba = m.rgba;
        item.image.width = m.width;
        item.image.height = m.height;
        item.image.scale = static_cast<float>(m.width) / m.w;
        item.x = m.x;
        item.y = m.y;
        item.w = m.w;
        item.h = m.h;
        _dragItems.push_back(std::move(item));
    }
}

std::string ExportCursor::DragKind(const std::string& op) {
    if (op == "copy") return "drag-copy";
    if (op == "link") return "drag-link";
    return "drag";
}

void ExportCursor::DrawDrag(IRenderer& renderer, const std::string& op, int count, float x, float y, float backingScale) {
    for (void* stale : _staleDragTextures) renderer.ReleaseTexture(stale);
    _staleDragTextures.clear();
    _drawn = Drawn();
    _drawn.kind = DragKind(op);
    _drawn.pointerX = x;
    _drawn.pointerY = y;
    _drawn.customGeneration = _customGeneration;
    _drawn.customWidth = _custom.width;
    _drawn.dragGeneration = _dragGeneration;
    _drawn.dragCount = count;
    const float s = backingScale > 0 ? backingScale : 1;
    // The items under the pointer, where the OS had them.
    float right = x, top = y;
    bool haveItem = false;
    for (auto& item : _dragItems) {
        if (!item.texture.texture && !Upload(renderer, item.image, &item.texture)) continue;
        const float left = std::round((x + item.x) * s) / s, itemTop = std::round((y + item.y) * s) / s;
        renderer.DrawTexturedQuad(Rect(left, itemTop, item.w, item.h), item.texture.texture, Color::White(), false, TextureFilter::Default);
        if (_drawn.dragItems++ == 0) {
            _drawn.itemX = left;
            _drawn.itemY = itemTop;
            _drawn.itemWidth = item.w;
            _drawn.itemHeight = item.h;
            right = left + item.w;
            top = itemTop;
            haveItem = true;
        }
    }
    // The arrow with the operation's badge; the plain arrow without one.
    const Texture* arrow = SystemTexture(renderer, _drawn.kind, s);
    if (!arrow) arrow = SystemTexture(renderer, "default", s);
    if (arrow) {
        DrawAt(renderer, *arrow, x, y, backingScale, &_drawn.x, &_drawn.y, &_drawn.width, &_drawn.height);
        _drawn.drawn = true;
    }
    // The count, at the first item's top right (beside the arrow with none).
    if (count > 1) {
        const std::string kind = "drag-count:" + std::to_string(count);
        if (const Texture* badge = SystemTexture(renderer, kind, s)) {
            const float bx = haveItem ? right : x + 16, by = haveItem ? top : y;
            float bw = 0, bh = 0;
            // Centred on that corner: the badge's hotspot is its middle.
            DrawAt(renderer, *badge, bx, by, backingScale, &_drawn.badgeX, &_drawn.badgeY, &bw, &bh);
            _drawn.badgeWidth = bw;
            _drawn.badgeHeight = bh;
            _drawn.badge = true;
        }
    }
}

std::string ExportCursor::DrawnJson() const {
    char buf[768];
    std::snprintf(buf, sizeof(buf),
                  "{\"kind\":\"%s\",\"drawn\":%s,\"pointerX\":%.3f,\"pointerY\":%.3f,\"x\":%.3f,\"y\":%.3f,\"width\":%.3f,"
                  "\"height\":%.3f,\"customWidth\":%d,\"customGeneration\":%llu,\"dragItems\":%d,\"dragCount\":%d,\"badge\":%s,"
                  "\"badgeX\":%.3f,\"badgeY\":%.3f,\"badgeWidth\":%.3f,\"badgeHeight\":%.3f,\"itemX\":%.3f,\"itemY\":%.3f,"
                  "\"itemWidth\":%.3f,\"itemHeight\":%.3f}",
                  _drawn.kind.size() < 64 && _drawn.kind.find_first_of("\"\\") == std::string::npos ? _drawn.kind.c_str() : "?",
                  _drawn.drawn ? "true" : "false", _drawn.pointerX, _drawn.pointerY, _drawn.x, _drawn.y, _drawn.width, _drawn.height,
                  _drawn.customWidth, static_cast<unsigned long long>(_drawn.customGeneration), _drawn.dragItems, _drawn.dragCount,
                  _drawn.badge ? "true" : "false", _drawn.badgeX, _drawn.badgeY, _drawn.badgeWidth, _drawn.badgeHeight, _drawn.itemX,
                  _drawn.itemY, _drawn.itemWidth, _drawn.itemHeight);
    return buf;
}

void ExportCursor::Release(IRenderer& renderer) {
    if (_customTexture.texture) renderer.ReleaseTexture(_customTexture.texture);
    _customTexture = Texture();
    for (auto& [key, t] : _system) {
        if (t.texture) renderer.ReleaseTexture(t.texture);
    }
    _system.clear();
    _systemMissing.clear();
    for (auto& item : _dragItems) {
        if (item.texture.texture) renderer.ReleaseTexture(item.texture.texture);
        item.texture = Texture();
    }
    for (void* stale : _staleDragTextures) renderer.ReleaseTexture(stale);
    _staleDragTextures.clear();
}

}  // namespace magerie
