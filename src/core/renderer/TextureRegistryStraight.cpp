// TextureRegistry::ReadStraightRGBA8: a texture's pixels as straight 8-bit
// RGBA for a build script's pixels() (design v2, docs/design/3d-pipeline.md
// section 5), one native pass where a QuickJS loop took 5 s at 4096.
#include "renderer/TextureRegistry.h"
#include "renderer/StraightAlpha.h"

#include <string>
#include <vector>

namespace magerie {

namespace {

// 8-bit premultiplied to straight, in place: the Windows exporter's division
// (D2DRenderer ExportTextureToFile) and the old JS loop's round(c * 255 / a).
void StraightFromPremultiplied8(uint8_t* px, size_t pixelCount) {
    for (size_t i = 0; i < pixelCount * 4; i += 4) {
        const int a = px[i + 3];
        if (a == 0) {
            px[i] = px[i + 1] = px[i + 2] = 0;
            continue;
        }
        if (a == 255) continue;
        for (int k = 0; k < 3; k++) {
            const int v = (static_cast<int>(px[i + k]) * 255 + a / 2) / a;
            px[i + k] = static_cast<uint8_t>(v > 255 ? 255 : v);
        }
    }
}

}  // namespace

bool TextureRegistry::ReadStraightRGBA8(const std::string& id, int width, int height, int maxSide, StraightRead& out) {
    out = StraightRead();
    if (!_renderer) {
        out.error = "There is no GPU to read the picture from.";
        return false;
    }
    void* source = GetTexture(id);
    int sw = 0, sh = 0;
    if (!source || !GetTextureInfo(id, sw, sh) || sw <= 0 || sh <= 0) {
        out.error = "There is no picture " + id + ".";
        return false;
    }
    const int tw = width > 0 ? width : sw;
    const int th = height > 0 ? height : sh;
    if (width < 0 || height < 0 || (width > 0) != (height > 0)) {
        out.error = "A read's size is a width and a height, both whole numbers of pixels.";
        return false;
    }
    if (tw > maxSide || th > maxSide) {
        out.error = "The picture is " + std::to_string(tw) + "x" + std::to_string(th) + "; a read is up to " + std::to_string(maxSide) + " a side.";
        return false;
    }
    if (tw > sw || th > sh) {
        out.error = "A read scales a picture down, not up: it is " + std::to_string(sw) + "x" + std::to_string(sh) + ".";
        return false;
    }

    // ResizeTexture box-filters a step of up to kBoxTaps:1 an axis (#570);
    // past that its taps spread out and miss texels. So halve an axis (a
    // 2 x 2 average) while it is more than kBoxTaps times the target, then
    // one box step to it. Intermediates are this read's own.
    constexpr int kBoxTaps = 16;   // kMaxTaps in both resizeTexture kernels
    void* at = source;
    int aw = sw, ah = sh;
    std::vector<void*> made;
    auto step = [&](int nw, int nh) {
        void* next = _renderer->ResizeTexture(at, nw, nh);
        if (!next) return false;
        made.push_back(next);
        at = next;
        aw = nw;
        ah = nh;
        return true;
    };
    bool ok = true;
    while (ok && (aw > tw * kBoxTaps || ah > th * kBoxTaps)) {
        ok = step(aw > tw * kBoxTaps ? aw / 2 : aw, ah > th * kBoxTaps ? ah / 2 : ah);
    }
    if (ok && (aw != tw || ah != th)) ok = step(tw, th);

    if (ok) {
        const size_t pixels = static_cast<size_t>(tw) * static_cast<size_t>(th);
        out.rgba.resize(pixels * 4);
        const IRenderer::ShaderOutputFormat format = _renderer->GetTextureFormat(at);
        if (format == IRenderer::ShaderOutputFormat::RGBA16F || format == IRenderer::ShaderOutputFormat::RGBA32F) {
            std::vector<float> floats(pixels * 4);
            ok = _renderer->ReadTextureDataFloat(at, tw, th, floats.data());
            if (ok) StraightFromPremultipliedFloat(floats.data(), pixels, out.rgba.data());
        } else {
            ok = _renderer->ReadTextureData(at, tw, th, out.rgba.data());
            if (ok) StraightFromPremultiplied8(out.rgba.data(), pixels);
        }
        if (!ok) out.error = "The GPU could not read the picture back.";
    } else {
        out.error = "The GPU could not scale the picture down.";
    }
    for (void* t : made) _renderer->ReleaseTexture(t);
    if (!ok) {
        out.rgba.clear();
        return false;
    }
    out.width = tw;
    out.height = th;
    return true;
}

}  // namespace magerie
