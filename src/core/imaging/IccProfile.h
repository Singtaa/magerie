#pragma once

// Reading an embedded ICC profile's bytes: the tags, the matrix colorants and
// the tone curves, and which of the spaces Magerie names it is. Plain C++ on
// both platforms. Two users: the Windows import's colour management
// (D2DRenderer.cpp, #790), and the straight file decode's colorSpace answer
// (renderer/StraightDecode.h, design v2). And the one profile Magerie writes,
// Display P3's, for the straight encode (renderer/StraightEncode.h).

#include <cstdint>
#include <vector>

namespace magerie {

// Big-endian u32 and s15Fixed16 at `p`.
uint32_t IccU32(const uint8_t* p);
double IccS15(const uint8_t* p);

// The tag's data and its length, or null when the profile has no such tag or
// it runs past the end of the profile.
const uint8_t* IccTag(const std::vector<uint8_t>& icc, const char sig[4], uint32_t* size);

// A TRC tag ('curv' or 'para') evaluated at x in [0, 1], or -1 when it can't
// be read.
double IccCurveAt(const uint8_t* t, uint32_t size, double x);

// sRGB's colorants, D50-adapted as an ICC profile stores them: the columns of
// its linear-RGB -> PCS XYZ matrix, red, green, blue.
extern const double kSRGBColorantsD50[3][3];

// True when the profile describes sRGB: matrix colorants within 0.005 of
// sRGB's and each curve within 0.002 of sRGB's at mid-grey (0.2140; gamma 2.2
// gives 0.2176, gamma 1.8 0.287). A LUT-based profile is not recognised.
bool IsSRGBProfile(const std::vector<uint8_t>& icc);

// True when it describes Display P3 (Apple's, every iPhone photo's): P3's
// D50-adapted colorants within 0.005 and sRGB's curve, as above.
bool IsDisplayP3Profile(const std::vector<uint8_t>& icc);

// The Display P3 profile a straight encode embeds (StraightEncode.h): ICC
// v4, a matrix of P3's D50-adapted colorants and sRGB's curve as 'para', a
// chad for D65, built here from the published values (no vendor bytes).
// IsDisplayP3Profile reads it as Display P3, ImageIO and WIC as P3.
std::vector<uint8_t> BuildDisplayP3Profile();

}  // namespace magerie
