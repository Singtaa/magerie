#pragma once

// A picture file's pixels for a build script's pixels({ file }) (design v2):
// straight 8-bit RGBA, row 0 the top, decoded on the CPU (never through the
// GPU), the stored values exactly, with no colour conversion. The file's
// orientation is applied, as the board shows the picture (on the Mac). A
// 16-bit file rounds to 8 as (v * 255 + 32767) / 65535 on both platforms.
// `colorSpace` names the space the numbers are in: "srgb" for an sRGB profile
// or none, "display-p3", or "other" (any other profile). The caller has
// already checked the path (pathPolicy access()): nothing is checked here.

#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

class IRenderer;
struct StoredImage;

struct StraightFile {
    int width = 0, height = 0;
    std::vector<uint8_t> rgba;
    std::string colorSpace;   // "srgb", "display-p3" or "other"
    std::string error;        // why not, in words, when it returns false
};

// The file at `path`, at most `maxSide` a side (its header is read first, so
// a bigger file is refused before it is decoded). Synchronous.
bool DecodeFileStraightRGBA8(IRenderer& renderer, const std::string& path, int maxSide, StraightFile& out);

// The rest of it, without a renderer, for a stored image already decoded:
// the size check, 16 to 8 bits, the orientation, the colour space. `name` is
// the file's, for the words.
bool FinishStraightDecode(StoredImage& stored, const std::string& name, int maxSide, StraightFile& out);

}  // namespace magerie
