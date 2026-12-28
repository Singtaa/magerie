// Color Palette Extraction — k-means in OKLCH perceptual color space
// Ported from js/src/nodes/filters/colorPalette/kmeans.ts

#include "renderer/ColorPaletteExtract.h"
#define _USE_MATH_DEFINES
#include <cmath>
#include <cstdlib>
#include <algorithm>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

namespace magerie {

// Color space conversion (matches js/src/utils/color.ts exactly)

static inline float srgbToLinear(float v) {
    return v <= 0.04045f ? v / 12.92f : std::pow((v + 0.055f) / 1.055f, 2.4f);
}

static inline float linearToSrgb(float v) {
    return v <= 0.0031308f ? v * 12.92f : 1.055f * std::pow(v, 1.0f / 2.4f) - 0.055f;
}

struct OklabColor { float L, a, b; };
struct OklchColor { float L, C, H; };

static OklabColor srgbToOklab(float r, float g, float b) {
    float lr = srgbToLinear(r);
    float lg = srgbToLinear(g);
    float lb = srgbToLinear(b);

    float l = std::cbrt(0.4122214708f * lr + 0.5363325363f * lg + 0.0514459929f * lb);
    float m = std::cbrt(0.2119034982f * lr + 0.6806995451f * lg + 0.1073969566f * lb);
    float s = std::cbrt(0.0883024619f * lr + 0.2817188376f * lg + 0.6299787005f * lb);

    return {
        0.2104542553f * l + 0.7936177850f * m - 0.0040720468f * s,
        1.9779984951f * l - 2.4285922050f * m + 0.4505937099f * s,
        0.0259040371f * l + 0.7827717662f * m - 0.8086757660f * s,
    };
}

static OklchColor srgbToOklch(float r, float g, float b) {
    OklabColor lab = srgbToOklab(r, g, b);
    float C = std::sqrt(lab.a * lab.a + lab.b * lab.b);
    float H = std::atan2(lab.b, lab.a) * 180.0f / (float)M_PI;
    if (H < 0) H += 360.0f;
    return { lab.L, C, C < 1e-4f ? 0.0f : H };
}

static void oklchToSrgb(float L, float C, float H, float& outR, float& outG, float& outB) {
    float hRad = H * (float)M_PI / 180.0f;
    float a = C * std::cos(hRad);
    float b = C * std::sin(hRad);

    // Oklab to linear RGB
    float l = (L + 0.3963377774f * a + 0.2158037573f * b);
    float m = (L - 0.1055613458f * a - 0.0638541728f * b);
    float s = (L - 0.0894841775f * a - 1.2914855480f * b);
    l = l * l * l;
    m = m * m * m;
    s = s * s * s;

    outR = std::max(0.0f, std::min(1.0f, linearToSrgb(+4.0767416621f * l - 3.3077115913f * m + 0.2309699292f * s)));
    outG = std::max(0.0f, std::min(1.0f, linearToSrgb(-1.2684380046f * l + 2.6097574011f * m - 0.3413193965f * s)));
    outB = std::max(0.0f, std::min(1.0f, linearToSrgb(-0.0041960863f * l - 0.7034186147f * m + 1.7076147010f * s)));
}

// OKLCH distance (matches JS implementation exactly)

static inline float oklchDistSq(float L1, float C1, float H1,
                                 float L2, float C2, float H2) {
    float dL = L1 - L2;
    float dC = C1 - C2;
    float dH = H1 - H2;
    if (dH > 180.0f) dH -= 360.0f;
    else if (dH < -180.0f) dH += 360.0f;
    float avgC = (C1 + C2) * 0.5f;
    float hueWeight = avgC * 0.01f;
    return dL * dL + dC * dC + hueWeight * dH * dH;
}

// Deterministic maximin initialization and main loop

// Colour population bin of an 8-bit pixel: 16 levels per channel. Integer, so
// every platform bins a pixel the same way.
static inline int populationBin(const uint8_t* px) {
    return ((px[0] >> 4) << 8) | ((px[1] >> 4) << 4) | (px[2] >> 4);
}

std::vector<PaletteColor> extractColorPalette(
    const uint8_t* pixelData,
    int totalPixels,
    int k,
    int maxSamples,
    bool ignoreTransparent,
    PaletteSortMode sortMode
) {
    if (!pixelData || totalPixels <= 0 || k <= 0) {
        return std::vector<PaletteColor>(k, {0,0,0,1, 1.0f/k, 0,0,0});
    }

    // Step 1: Subsample and convert to OKLCH + precompute sin/cos of hue
    int stride = std::max(1, totalPixels / maxSamples);
    int maxN = std::min(maxSamples, totalPixels);

    std::vector<float> sL(maxN), sC(maxN), sH(maxN), sSinH(maxN), sCosH(maxN);
    std::vector<int> sBin(maxN);
    std::vector<int> binCount(16 * 16 * 16, 0);
    int n = 0;

    for (int i = 0; i < totalPixels && n < maxN; i += stride) {
        int off = i * 4;
        if (ignoreTransparent && pixelData[off + 3] < 25) continue;
        float r = pixelData[off] / 255.0f;
        float g = pixelData[off + 1] / 255.0f;
        float b = pixelData[off + 2] / 255.0f;
        OklchColor c = srgbToOklch(r, g, b);
        sL[n] = c.L;
        sC[n] = c.C;
        sH[n] = c.H;
        float hRad = c.H * (float)M_PI / 180.0f;
        sSinH[n] = std::sin(hRad);
        sCosH[n] = std::cos(hRad);
        sBin[n] = populationBin(pixelData + off);
        binCount[sBin[n]]++;
        n++;
    }

    if (n == 0) {
        return std::vector<PaletteColor>(k, {0,0,0,1, 1.0f/k, 0,0,0});
    }

    int effectiveK = std::min(k, n);

    // Step 2: deterministic maximin initialization (#908): a random start
    // (k-means++) gives one image a different palette on every run. Plain
    // maximin (each next centre the sample farthest from
    // the chosen ones) is deterministic but picks outliers, a single
    // specular pixel; weighting the distance by how many samples share the
    // pixel's population bin picks colours that are both distinct and
    // common. The first centre is the most populated bin; ties go to the
    // lowest sample index. No random number or std distribution anywhere,
    // so the Mac and Windows start from the same centres.
    std::vector<float> cL(effectiveK), cC(effectiveK), cH(effectiveK);
    std::vector<float> distances(n);

    int first = 0;
    for (int i = 1; i < n; i++) {
        if (binCount[sBin[i]] > binCount[sBin[first]]) first = i;
    }
    cL[0] = sL[first]; cC[0] = sC[first]; cH[0] = sH[first];

    for (int ci = 1; ci < effectiveK; ci++) {
        int pi = ci - 1;
        int sel = 0;
        double bestScore = -1.0;
        for (int i = 0; i < n; i++) {
            float d = oklchDistSq(sL[i], sC[i], sH[i], cL[pi], cC[pi], cH[pi]);
            if (ci == 1 || d < distances[i]) distances[i] = d;
            double score = (double)binCount[sBin[i]] * (double)distances[i];
            if (score > bestScore) { bestScore = score; sel = i; }
        }
        cL[ci] = sL[sel]; cC[ci] = sC[sel]; cH[ci] = sH[sel];
    }

    // Step 3: k-means iterations
    const int maxIter = 20;
    std::vector<int> assignments(n, 0);
    std::vector<double> accumL(effectiveK), accumC(effectiveK);
    std::vector<double> accumSin(effectiveK), accumCos(effectiveK);
    std::vector<int> counts(effectiveK);

    for (int iter = 0; iter < maxIter; iter++) {
        // Assign each sample to nearest centroid
        bool changed = false;
        for (int i = 0; i < n; i++) {
            float iL = sL[i], iC = sC[i], iH = sH[i];
            int best = 0;
            float bestDist = 1e30f;
            for (int ci = 0; ci < effectiveK; ci++) {
                float d = oklchDistSq(iL, iC, iH, cL[ci], cC[ci], cH[ci]);
                if (d < bestDist) { bestDist = d; best = ci; }
            }
            if (best != assignments[i]) { assignments[i] = best; changed = true; }
        }
        if (!changed) break;

        // Recompute centroids with circular hue averaging (precomputed sin/cos)
        std::fill(accumL.begin(), accumL.end(), 0.0);
        std::fill(accumC.begin(), accumC.end(), 0.0);
        std::fill(accumSin.begin(), accumSin.end(), 0.0);
        std::fill(accumCos.begin(), accumCos.end(), 0.0);
        std::fill(counts.begin(), counts.end(), 0);

        for (int i = 0; i < n; i++) {
            int ci = assignments[i];
            accumL[ci] += sL[i];
            accumC[ci] += sC[i];
            accumSin[ci] += sSinH[i];
            accumCos[ci] += sCosH[i];
            counts[ci]++;
        }
        for (int ci = 0; ci < effectiveK; ci++) {
            if (counts[ci] > 0) {
                cL[ci] = (float)(accumL[ci] / counts[ci]);
                cC[ci] = (float)(accumC[ci] / counts[ci]);
                float h = std::atan2((float)(accumSin[ci] / counts[ci]),
                                     (float)(accumCos[ci] / counts[ci]))
                          * 180.0f / (float)M_PI;
                if (h < 0) h += 360.0f;
                cH[ci] = h;
            }
        }
    }

    // Step 4: Build results
    std::fill(counts.begin(), counts.end(), 0);
    for (int i = 0; i < n; i++) counts[assignments[i]]++;

    std::vector<PaletteColor> results;
    results.reserve(k);
    for (int ci = 0; ci < effectiveK; ci++) {
        float r, g, b;
        oklchToSrgb(cL[ci], cC[ci], cH[ci], r, g, b);
        results.push_back({
            r, g, b, 1.0f,
            (float)counts[ci] / (float)n,
            cL[ci], cC[ci], cH[ci]
        });
    }

    // Pad if fewer clusters than requested
    while ((int)results.size() < k) {
        results.push_back(results.back());
        results.back().weight = 0;
    }

    // Step 5: Sort
    switch (sortMode) {
        case PaletteSortMode::Frequency:
            std::sort(results.begin(), results.end(),
                [](const PaletteColor& a, const PaletteColor& b) { return a.weight > b.weight; });
            break;
        case PaletteSortMode::Hue:
            std::sort(results.begin(), results.end(),
                [](const PaletteColor& a, const PaletteColor& b) { return a.hue < b.hue; });
            break;
        case PaletteSortMode::Lightness:
            std::sort(results.begin(), results.end(),
                [](const PaletteColor& a, const PaletteColor& b) { return a.lightness < b.lightness; });
            break;
        case PaletteSortMode::Chroma:
            std::sort(results.begin(), results.end(),
                [](const PaletteColor& a, const PaletteColor& b) { return a.chroma > b.chroma; });
            break;
    }

    return results;
}

} // namespace magerie
