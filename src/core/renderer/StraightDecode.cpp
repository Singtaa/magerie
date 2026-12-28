#include "renderer/StraightDecode.h"
#include "imaging/IccProfile.h"
#include "async/DecodedImage.h"
#include "renderer/IRenderer.h"

#include <utility>

namespace magerie {

namespace {

std::string NameOf(const std::string& path) {
    const size_t slash = path.find_last_of("/\\");
    return slash == std::string::npos ? path : path.substr(slash + 1);
}

std::string TooBig(const std::string& name, int w, int h, int maxSide) {
    return name + " is " + std::to_string(w) + "x" + std::to_string(h) + "; a read is up to " + std::to_string(maxSide) + " a side.";
}

// The stored pixel (sx, sy) that oriented pixel (x, y) shows, for EXIF / TIFF
// orientation `o` on a w x h stored image: 2 mirrors, 3 turns half round, 4
// flips, 5 transposes, 6 turns a quarter clockwise, 7 transverses, 8 turns a
// quarter anticlockwise. 5 to 8 swap the sides.
void SourceOf(int o, int w, int h, int x, int y, int& sx, int& sy) {
    switch (o) {
    case 2: sx = w - 1 - x; sy = y; break;
    case 3: sx = w - 1 - x; sy = h - 1 - y; break;
    case 4: sx = x; sy = h - 1 - y; break;
    case 5: sx = y; sy = x; break;
    case 6: sx = y; sy = h - 1 - x; break;
    case 7: sx = w - 1 - y; sy = h - 1 - x; break;
    case 8: sx = w - 1 - y; sy = x; break;
    default: sx = x; sy = y; break;
    }
}

}  // namespace

bool FinishStraightDecode(StoredImage& stored, const std::string& name, int maxSide, StraightFile& out) {
    out = StraightFile();
    switch (stored.failure) {
    case StoredImage::Failure::None: break;
    case StoredImage::Failure::NotAPicture: out.error = name + " is not a picture Magerie reads."; return false;
    case StoredImage::Failure::ColourModel: out.error = name + " stores " + (stored.model.empty() ? std::string("its colour") : stored.model) + " colour; a read takes RGB and grey pictures."; return false;
    case StoredImage::Failure::Float: out.error = name + " stores floating-point colour; a read takes 8- and 16-bit pictures."; return false;
    case StoredImage::Failure::TooBig: {
        const bool swap = stored.orientation >= 5 && stored.orientation <= 8;
        out.error = TooBig(name, swap ? stored.height : stored.width, swap ? stored.width : stored.height, maxSide);
        return false;
    }
    case StoredImage::Failure::Failed: out.error = name + " could not be decoded."; return false;
    }
    const int w = stored.width, h = stored.height;
    const size_t pixels = static_cast<size_t>(w > 0 ? w : 0) * static_cast<size_t>(h > 0 ? h : 0);
    const bool eight = stored.rgba8.size() == pixels * 4, sixteen = stored.rgba16.size() == pixels * 4;
    if (pixels == 0 || (!eight && !sixteen)) {
        out.error = name + " could not be decoded.";
        return false;
    }
    if (w > maxSide || h > maxSide) {
        const bool swap = stored.orientation >= 5 && stored.orientation <= 8;
        out.error = TooBig(name, swap ? h : w, swap ? w : h, maxSide);
        return false;
    }
    std::vector<uint8_t> rgba;
    if (eight) {
        rgba = std::move(stored.rgba8);
    } else {
        rgba.resize(pixels * 4);
        for (size_t i = 0; i < rgba.size(); i++) rgba[i] = static_cast<uint8_t>((static_cast<uint32_t>(stored.rgba16[i]) * 255u + 32767u) / 65535u);
        stored.rgba16.clear();
    }
    const int o = stored.orientation >= 1 && stored.orientation <= 8 ? stored.orientation : 1;
    if (o == 1) {
        out.width = w;
        out.height = h;
        out.rgba = std::move(rgba);
    } else {
        const bool swap = o >= 5;
        out.width = swap ? h : w;
        out.height = swap ? w : h;
        out.rgba.resize(pixels * 4);
        uint32_t* to = reinterpret_cast<uint32_t*>(out.rgba.data());
        const uint32_t* from = reinterpret_cast<const uint32_t*>(rgba.data());
        for (int y = 0; y < out.height; y++) {
            for (int x = 0; x < out.width; x++) {
                int sx = 0, sy = 0;
                SourceOf(o, w, h, x, y, sx, sy);
                to[static_cast<size_t>(y) * out.width + x] = from[static_cast<size_t>(sy) * w + sx];
            }
        }
    }
    out.colorSpace = stored.icc.empty() || IsSRGBProfile(stored.icc) ? "srgb" : IsDisplayP3Profile(stored.icc) ? "display-p3" : "other";
    return true;
}

bool DecodeFileStraightRGBA8(IRenderer& renderer, const std::string& path, int maxSide, StraightFile& out) {
    const std::string name = NameOf(path);
    StoredImage stored;
    renderer.DecodeStoredImage(path, maxSide, stored);
    if (stored.failure == StoredImage::Failure::None && stored.rgba8.empty() && stored.rgba16.empty()) {
        stored.failure = StoredImage::Failure::Failed;
    }
    return FinishStraightDecode(stored, name, maxSide, out);
}

}  // namespace magerie
