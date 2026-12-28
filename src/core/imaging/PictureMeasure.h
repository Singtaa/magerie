#pragma once

// A script's picture checks: stats, compare and edges over a
// picture, inside a mask, a box, a channel rule or named regions, and per band
// of rows or columns. Pure portable C++ on the CPU, so the pixels never cross
// into a script's QuickJS sandbox (10-50x slower on numeric loops) and a check
// of picture files needs no GPU (`magerie run --light`).
//
// The run_script host (js/src/mcp/runScript.ts) reads every picture a check
// names as straight RGBA8, row 0 the top, and hands them to MeasurePicture
// with the request as JSON; bound as magerie.imaging.measurePicture
// (scripting/bindings/ImagingBindings.cpp). The edge measures are the
// hfedge.py of a game's judge, number for number
// (js/tests/script-picture-checks.test.tsx pins them against its output).

#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

struct MeasuredPicture {
    const uint8_t* rgba = nullptr;  // width * height * 4, straight
    int width = 0;
    int height = 0;
};

// Request (JSON object; every key optional):
//   mask       a selection (below): which pixels the check reads
//   regions    [{ name, ...selection }]: each also inside `mask`
//   rows       N: N bands of rows, top to bottom, each inside `mask`
//   columns    N: N bands of columns, left to right
//   threshold  compare: a pixel changed when its largest channel step is
//              over this (0 to 1; default 0, any step)
//   erode      edges: steps of a 4-neighbour erosion of each selection,
//              the image's border counting as outside (default 0)
//   stretch    edges: streaks, flat and blotch read on the selection's crop
//              (its box plus 12 pixels, clamped) with rows stretched this
//              many times (linear for the luma, nearest for the mask), as the
//              UV-stretched model shows it; hard, sharp and sobel stay on the
//              picture (default 1, no crop)
//   hard       edges: the Sobel level (0 to 1) whose share over it is `hard`
//   contrast   edges: the 4x4 contrast over which `sharp` reads (default 12/255)
//   flatStd    edges: the 5x5 standard deviation under which a pixel is flat
//              (default 1.2/255)
// Selection: { picture: i } (pictures[i] chooses a pixel where its luma x
// alpha is at least half; the same size as the source), { box: [x, y, w, h] }
// (pixels, clamped to the picture), { rule: "r > 1.25*g and l < 0.8" }; given
// together they intersect.

// Rule grammar: clauses joined by `and` (or `&&`); a clause is two sums
// compared by <, <=, > or >=; a sum is terms joined by + or -; a term is a
// number, a channel, or a number times a channel (`1.25*g` or `1.25 g`).
// Channels, each 0 to 1 except h: r g b a, l (Rec. 601 luma), h (HSV hue in
// degrees), s (HSV saturation), v (HSV value). Anything else is refused with
// the rule quoted.

/** kind "stats" (pictures[0]), "compare" (pictures[0] against pictures[1],
 *  the same size) or "edges" (pictures[0]); mask pictures follow, named by
 *  index in the request. True with `json` the answer; false with `error` in
 *  words. Synchronous; a few ms at 256, about 0.3 s for edges at 1024. */
bool MeasurePicture(const std::string& kind, const std::vector<MeasuredPicture>& pictures,
                    const std::string& requestJson, std::string& json, std::string& error);

} // namespace magerie
