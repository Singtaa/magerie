#include "video/ExportSettings.h"

#include "json/Json.h"

#include <cmath>

namespace magerie {

ExportSettings ReadExportSettings(std::string_view json) {
    ExportSettings s;
    json::Value root;
    if (!json::Parse(json, root) || !root.IsObject()) return s;

    const std::string container = root.StringOr("container", "mp4");
    s.isMov = container == "mov";
    if (container == "png-seq") s.format = 1;
    else if (container == "gif") s.format = 2;

    const std::string codec = root.StringOr("codec", "h264");
    s.hevcAlpha = codec == "hevc-alpha";
    s.hevc = codec == "hevc" || s.hevcAlpha;

    const std::string quality = root.StringOr("quality", "medium");
    if (quality == "low") s.bpp = 0.05;
    else if (quality == "high") s.bpp = 0.20;
    else s.bpp = 0.10;

    const double kbps = root.NumberOr("bitrateKbps", 0);
    // JS writes a whole number; the upper bound keeps llround in range.
    if (kbps > 0 && kbps < 9.2e15) s.bitrateKbps = std::llround(kbps);
    return s;
}

}  // namespace magerie
