#pragma once

// Export settings as JS writes them (#819): js/src/app/useVideoExport.ts
// serializes { container, codec, quality, bitrateKbps } (VideoExportSettings
// in js/src/video/types.ts). Both engines read them here, through the core
// JSON reader, so neither parses JSON of its own.

#include <string_view>

namespace magerie {

struct ExportSettings {
    bool isMov = false;          // container "mov" (default mp4)
    int format = 0;              // 0 = video, 1 = PNG sequence ("png-seq"), 2 = GIF ("gif") (#449 leg 2)
    bool hevc = false;           // codec "hevc" or "hevc-alpha" (default h264)
    bool hevcAlpha = false;      // codec "hevc-alpha": HEVC with an alpha layer (#449 leg 2, Mac only)
    double bpp = 0.10;           // quality bits-per-pixel: low 0.05 / medium 0.10 / high 0.20
    long long bitrateKbps = 0;   // explicit average video bitrate (#449); 0 = the bpp ladder
};

// Absent fields, fields of another type, unknown values and settings that do
// not parse all keep the defaults above.
ExportSettings ReadExportSettings(std::string_view json);

}  // namespace magerie
