// ICC profile reading (IccProfile.h), moved here from D2DRenderer.cpp (#790)
// for its second user, the straight file decode (design v2).
#include "imaging/IccProfile.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace magerie {

uint32_t IccU32(const uint8_t* p) {
    return (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | uint32_t(p[3]);
}

double IccS15(const uint8_t* p) {
    return static_cast<int32_t>(IccU32(p)) / 65536.0;
}

// The tag's data, or null when the profile has no such tag or it runs past
// the end of the profile.
const uint8_t* IccTag(const std::vector<uint8_t>& icc, const char sig[4], uint32_t* size) {
    if (icc.size() < 132) return nullptr;
    const uint32_t count = IccU32(&icc[128]);
    if (count > (icc.size() - 132) / 12) return nullptr;
    const uint32_t want = IccU32(reinterpret_cast<const uint8_t*>(sig));
    for (uint32_t i = 0; i < count; i++) {
        const uint8_t* e = &icc[132 + i * 12];
        if (IccU32(e) != want) continue;
        const uint32_t offset = IccU32(e + 4), length = IccU32(e + 8);
        if (offset > icc.size() || length > icc.size() - offset) return nullptr;
        *size = length;
        return &icc[offset];
    }
    return nullptr;
}

// A TRC tag ('curv' or 'para') evaluated at x in [0, 1], or -1 when it
// can't be read.
double IccCurveAt(const uint8_t* t, uint32_t size, double x) {
    if (size < 12) return -1;
    const uint32_t type = IccU32(t);
    if (type == IccU32(reinterpret_cast<const uint8_t*>("curv"))) {
        const uint32_t n = IccU32(t + 8);
        if (n > (size - 12) / 2) return -1;
        if (n == 0) return x;   // identity
        if (n == 1) return std::pow(x, ((t[12] << 8) | t[13]) / 256.0);
        const double p = x * (n - 1);
        const uint32_t i = std::min(static_cast<uint32_t>(p), n - 2);
        const double a = ((t[12 + i * 2] << 8) | t[13 + i * 2]) / 65535.0;
        const double b = ((t[14 + i * 2] << 8) | t[15 + i * 2]) / 65535.0;
        return a + (b - a) * (p - i);
    }
    if (type == IccU32(reinterpret_cast<const uint8_t*>("para"))) {
        static const uint32_t kParams[] = {1, 3, 4, 5, 7};
        const uint32_t fn = (t[8] << 8) | t[9];
        if (fn > 4 || size < 12 + kParams[fn] * 4) return -1;
        double g[7] = {0, 1, 0, 0, 0, 0, 0};
        for (uint32_t i = 0; i < kParams[fn]; i++) g[i] = IccS15(t + 12 + i * 4);
        // Types 1 and 2 divide by b to find their break point; a zero b is not
        // a curve any CMM agrees on, so the profile goes to WIC.
        if ((fn == 1 || fn == 2) && g[1] == 0) return -1;
        switch (fn) {
        case 0: return std::pow(x, g[0]);
        case 1: return x >= -g[2] / g[1] ? std::pow(g[1] * x + g[2], g[0]) : 0;
        case 2: return x >= -g[2] / g[1] ? std::pow(g[1] * x + g[2], g[0]) + g[3] : g[3];
        case 3: return x >= g[4] ? std::pow(g[1] * x + g[2], g[0]) : g[3] * x;
        default: return x >= g[4] ? std::pow(g[1] * x + g[2], g[0]) + g[5] : g[3] * x + g[6];
        }
    }
    return -1;
}

// sRGB's colorants, D50-adapted as an ICC profile stores them: the columns of
// its linear-RGB -> PCS XYZ matrix, red, green, blue.
const double kSRGBColorantsD50[3][3] = {
    {0.43607, 0.22249, 0.01392},
    {0.38515, 0.71687, 0.09708},
    {0.14307, 0.06061, 0.71410},
};

// True when an ICC profile describes sRGB: matrix colorants within 0.005 of
// sRGB's D50-adapted ones (every sRGB profile carries them: Apple's, HP's,
// the ICC's v4) and each curve within 0.002 of sRGB's at mid-grey (0.2140;
// gamma 2.2 gives 0.2176, gamma 1.8 0.287). The tolerance is tight enough to
// send a gamma 2.2 curve with sRGB colorants through the transform, as the
// Mac's ColorSync converts it (up to ~3 levels in the shadows), and loose
// enough for a sampled sRGB curve (a 26-entry table interpolates to within
// 0.0005). A LUT-based profile without colorants is not
// recognised and goes through the transform, which for real sRGB is the
// identity within a level.
bool IsSRGBProfile(const std::vector<uint8_t>& icc) {
    const char* xyzTags[3] = {"rXYZ", "gXYZ", "bXYZ"};
    for (int c = 0; c < 3; c++) {
        uint32_t size = 0;
        const uint8_t* t = IccTag(icc, xyzTags[c], &size);
        if (!t || size < 20) return false;
        for (int i = 0; i < 3; i++) {
            if (std::fabs(IccS15(t + 8 + i * 4) - kSRGBColorantsD50[c][i]) > 0.005) return false;
        }
    }
    for (const char* sig : {"rTRC", "gTRC", "bTRC"}) {
        uint32_t size = 0;
        const uint8_t* t = IccTag(icc, sig, &size);
        if (!t || std::fabs(IccCurveAt(t, size, 0.5) - 0.2140) > 0.002) return false;
    }
    return true;
}

// Display P3's colorants, D50-adapted: Apple's profile (the same numbers
// js/tests/import-wide-gamut.test.tsx builds its P3 profile from).
static const double kDisplayP3ColorantsD50[3][3] = {
    {0.51512, 0.24120, -0.00105},
    {0.29198, 0.69225, 0.04189},
    {0.15710, 0.06657, 0.78407},
};

bool IsDisplayP3Profile(const std::vector<uint8_t>& icc) {
    const char* xyzTags[3] = {"rXYZ", "gXYZ", "bXYZ"};
    for (int c = 0; c < 3; c++) {
        uint32_t size = 0;
        const uint8_t* t = IccTag(icc, xyzTags[c], &size);
        if (!t || size < 20) return false;
        for (int i = 0; i < 3; i++) {
            if (std::fabs(IccS15(t + 8 + i * 4) - kDisplayP3ColorantsD50[c][i]) > 0.005) return false;
        }
    }
    for (const char* sig : {"rTRC", "gTRC", "bTRC"}) {
        uint32_t size = 0;
        const uint8_t* t = IccTag(icc, sig, &size);
        if (!t || std::fabs(IccCurveAt(t, size, 0.5) - 0.2140) > 0.002) return false;
    }
    return true;
}

namespace {

void IccPut32(std::vector<uint8_t>& v, uint32_t x) { for (int i = 3; i >= 0; i--) v.push_back(uint8_t(x >> (8 * i))); }
void IccPutS15(std::vector<uint8_t>& v, double d) { IccPut32(v, static_cast<uint32_t>(static_cast<int32_t>(std::lround(d * 65536.0)))); }
void IccPutSig(std::vector<uint8_t>& v, const char s[4]) { v.insert(v.end(), s, s + 4); }

std::vector<uint8_t> IccXyz(double x, double y, double z) {
    std::vector<uint8_t> v;
    IccPutSig(v, "XYZ ");
    IccPut32(v, 0);
    IccPutS15(v, x); IccPutS15(v, y); IccPutS15(v, z);
    return v;
}

std::vector<uint8_t> IccMluc(const char* text) {
    std::vector<uint8_t> v;
    IccPutSig(v, "mluc");
    IccPut32(v, 0);
    IccPut32(v, 1);    // one record
    IccPut32(v, 12);   // record size
    v.insert(v.end(), {'e', 'n', 'U', 'S'});
    const size_t n = std::strlen(text);
    IccPut32(v, static_cast<uint32_t>(n * 2));
    IccPut32(v, 28);
    for (size_t i = 0; i < n; i++) { v.push_back(0); v.push_back(static_cast<uint8_t>(text[i])); }
    return v;
}

}  // namespace

std::vector<uint8_t> BuildDisplayP3Profile() {
    // sRGB's curve: Y = (aX + b)^g past d, cX below (para function 3).
    std::vector<uint8_t> trc;
    IccPutSig(trc, "para");
    IccPut32(trc, 0);
    trc.insert(trc.end(), {0, 3, 0, 0});
    IccPutS15(trc, 2.4);
    IccPutS15(trc, 1.0 / 1.055);
    IccPutS15(trc, 0.055 / 1.055);
    IccPutS15(trc, 1.0 / 12.92);
    IccPutS15(trc, 0.04045);
    // Bradford D65 -> D50, as Apple's Display P3 stores it.
    static const double kChad[9] = {1.047882, 0.022918, -0.050217, 0.029586, 0.990478, -0.017075, -0.009247, 0.015075, 0.751678};
    std::vector<uint8_t> chad;
    IccPutSig(chad, "sf32");
    IccPut32(chad, 0);
    for (double m : kChad) IccPutS15(chad, m);

    struct Tag { const char* sig; std::vector<uint8_t> data; int same; };
    std::vector<Tag> tags = {
        {"desc", IccMluc("Display P3"), -1},
        {"cprt", IccMluc("No copyright, use freely"), -1},
        {"wtpt", IccXyz(0.9642, 1.0, 0.8249), -1},
        {"chad", chad, -1},
        {"rXYZ", IccXyz(0.515121, 0.241196, -0.001053), -1},
        {"gXYZ", IccXyz(0.291977, 0.692245, 0.041885), -1},
        {"bXYZ", IccXyz(0.157104, 0.066574, 0.784073), -1},
        {"rTRC", trc, -1},
        {"gTRC", {}, 7},
        {"bTRC", {}, 7},
    };
    const uint32_t tableEnd = 128 + 4 + 12 * static_cast<uint32_t>(tags.size());
    std::vector<uint32_t> offset(tags.size()), size(tags.size());
    uint32_t at = tableEnd;
    for (size_t i = 0; i < tags.size(); i++) {
        if (tags[i].same >= 0) { offset[i] = offset[tags[i].same]; size[i] = size[tags[i].same]; continue; }
        offset[i] = at;
        size[i] = static_cast<uint32_t>(tags[i].data.size());
        at = (at + size[i] + 3) & ~3u;
    }
    std::vector<uint8_t> v;
    IccPut32(v, at);                 // size
    IccPut32(v, 0);                  // CMM
    IccPut32(v, 0x04300000);         // v4.3
    IccPutSig(v, "mntr");
    IccPutSig(v, "RGB ");
    IccPutSig(v, "XYZ ");
    for (uint16_t d : {2026, 1, 1, 0, 0, 0}) { v.push_back(uint8_t(d >> 8)); v.push_back(uint8_t(d)); }
    IccPutSig(v, "acsp");
    v.resize(64, 0);                 // platform, flags, device, attributes
    IccPut32(v, 0);                  // perceptual
    IccPut32(v, 0x0000F6D6);         // D50, as the spec writes it
    IccPut32(v, 0x00010000);
    IccPut32(v, 0x0000D32D);
    v.resize(128, 0);                // creator, ID, reserved
    IccPut32(v, static_cast<uint32_t>(tags.size()));
    for (size_t i = 0; i < tags.size(); i++) {
        IccPutSig(v, tags[i].sig);
        IccPut32(v, offset[i]);
        IccPut32(v, size[i]);
    }
    for (size_t i = 0; i < tags.size(); i++) {
        if (tags[i].same >= 0) continue;
        v.insert(v.end(), tags[i].data.begin(), tags[i].data.end());
        while (v.size() % 4) v.push_back(0);
    }
    return v;
}

}  // namespace magerie
