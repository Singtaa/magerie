#include "renderer/StraightEncode.h"
#include "imaging/IccProfile.h"
#include "renderer/PngEncoder.h"

#include <webp/encode.h>

#include <cstring>
#include <limits>

namespace magerie {

namespace {

void PutLE16(std::vector<uint8_t>& v, uint16_t x) { v.push_back(uint8_t(x)); v.push_back(uint8_t(x >> 8)); }
void PutLE32(std::vector<uint8_t>& v, uint32_t x) { for (int i = 0; i < 4; i++) v.push_back(uint8_t(x >> (8 * i))); }
void SetLE32(std::vector<uint8_t>& v, size_t at, uint32_t x) { for (int i = 0; i < 4; i++) v[at + i] = uint8_t(x >> (8 * i)); }

bool Opaque(const uint8_t* rgba, size_t pixels, size_t* notOpaque = nullptr) {
    size_t n = 0;
    for (size_t i = 0; i < pixels; i++) n += rgba[i * 4 + 3] != 255;
    if (notOpaque) *notOpaque = n;
    return n == 0;
}

// Baseline TIFF, little-endian, one uncompressed strip: RGB, or RGBA with
// the alpha marked unassociated (ExtraSamples 2), so a reader takes the
// colour as given. 72 dpi, as ImageIO and WIC write. The ICC profile, when
// given, in tag 34675.
std::vector<uint8_t> WriteTiff(const uint8_t* rgba, int width, int height, const std::vector<uint8_t>* icc) {
    const size_t pixels = static_cast<size_t>(width) * static_cast<size_t>(height);
    const bool opaque = Opaque(rgba, pixels);
    const uint16_t spp = opaque ? 3 : 4;
    const uint64_t stripBytes = static_cast<uint64_t>(pixels) * spp;
    if (stripBytes > std::numeric_limits<uint32_t>::max() - (1u << 20)) return {};

    struct Entry { uint16_t tag, type; uint32_t count, value; };
    const uint16_t kShort = 3, kLong = 4, kRational = 5, kUndefined = 7;
    // Data past the IFD, at offsets fixed below.
    const int entries = 13 + (opaque ? 0 : 1) + (icc ? 1 : 0);
    const uint32_t ifdAt = 8;
    const uint32_t extraAt = ifdAt + 2 + 12 * entries + 4;
    const uint32_t bitsAt = extraAt;                 // spp shorts
    const uint32_t xresAt = bitsAt + 2 * spp;        // 8 bytes
    const uint32_t yresAt = xresAt + 8;
    const uint32_t iccAt = yresAt + 8;
    const uint32_t iccLen = icc ? static_cast<uint32_t>(icc->size()) : 0;
    const uint32_t stripAt = (iccAt + iccLen + 1) & ~1u;

    std::vector<Entry> e = {
        {256, kLong, 1, static_cast<uint32_t>(width)},
        {257, kLong, 1, static_cast<uint32_t>(height)},
        {258, kShort, spp, bitsAt},
        {259, kShort, 1, 1},                          // no compression
        {262, kShort, 1, 2},                          // RGB
        {273, kLong, 1, stripAt},
        {277, kShort, 1, spp},
        {278, kLong, 1, static_cast<uint32_t>(height)},
        {279, kLong, 1, static_cast<uint32_t>(stripBytes)},
        {282, kRational, 1, xresAt},
        {283, kRational, 1, yresAt},
        {284, kShort, 1, 1},                          // chunky
        {296, kShort, 1, 2},                          // inch
    };
    if (!opaque) e.push_back({338, kShort, 1, 2});   // unassociated alpha
    if (icc) e.push_back({34675, kUndefined, iccLen, iccAt});

    std::vector<uint8_t> out;
    try {
        out.reserve(stripAt + stripBytes);
    } catch (...) {
        return {};
    }
    out.insert(out.end(), {'I', 'I', 42, 0});
    PutLE32(out, ifdAt);
    PutLE16(out, static_cast<uint16_t>(e.size()));
    for (const Entry& x : e) {
        PutLE16(out, x.tag);
        PutLE16(out, x.type);
        PutLE32(out, x.count);
        // A SHORT that fits sits in the field's first two bytes.
        if (x.type == kShort && x.count == 1) { PutLE16(out, static_cast<uint16_t>(x.value)); PutLE16(out, 0); }
        else PutLE32(out, x.value);
    }
    PutLE32(out, 0);   // no next IFD
    for (int k = 0; k < spp; k++) PutLE16(out, 8);
    for (int k = 0; k < 2; k++) { PutLE32(out, 72); PutLE32(out, 1); }
    if (icc) out.insert(out.end(), icc->begin(), icc->end());
    while (out.size() < stripAt) out.push_back(0);
    if (opaque) {
        for (size_t i = 0; i < pixels; i++) out.insert(out.end(), rgba + i * 4, rgba + i * 4 + 3);
    } else {
        out.insert(out.end(), rgba, rgba + pixels * 4);
    }
    return out;
}

// Lossless WebP with libwebp's exact flag: every RGB kept, alpha 0 too.
// With a profile, the RIFF is rebuilt with a VP8X header and an ICCP chunk
// before the image's own chunk (the WebP container spec's order).
std::vector<uint8_t> WriteWebp(const uint8_t* rgba, int width, int height, const std::vector<uint8_t>* icc) {
    WebPConfig config;
    WebPPicture picture;
    if (!WebPConfigInit(&config) || !WebPPictureInit(&picture)) return {};
    config.lossless = 1;
    config.exact = 1;
    config.quality = 75;   // lossless: the effort, not the loss
    config.method = 4;
    picture.use_argb = 1;
    picture.width = width;
    picture.height = height;
    if (!WebPPictureImportRGBA(&picture, rgba, width * 4)) {
        WebPPictureFree(&picture);
        return {};
    }
    WebPMemoryWriter writer;
    WebPMemoryWriterInit(&writer);
    picture.writer = WebPMemoryWrite;
    picture.custom_ptr = &writer;
    const int ok = WebPEncode(&config, &picture);
    WebPPictureFree(&picture);
    std::vector<uint8_t> riff;
    if (ok && writer.size >= 12) riff.assign(writer.mem, writer.mem + writer.size);
    WebPMemoryWriterClear(&writer);
    if (riff.empty() || !icc) return riff;

    // The image's chunks, past "RIFF" size "WEBP"; any VP8X libwebp wrote is
    // replaced by ours.
    std::vector<uint8_t> body;
    bool alpha = !Opaque(rgba, static_cast<size_t>(width) * static_cast<size_t>(height));
    for (size_t at = 12; at + 8 <= riff.size();) {
        const uint32_t size = riff[at + 4] | (riff[at + 5] << 8) | (riff[at + 6] << 16) | (static_cast<uint32_t>(riff[at + 7]) << 24);
        const size_t whole = 8 + size + (size & 1);
        if (at + whole > riff.size()) return {};
        if (std::memcmp(&riff[at], "VP8X", 4) == 0) {
            if (size >= 1 && (riff[at + 8] & 0x10)) alpha = true;
        } else {
            body.insert(body.end(), riff.begin() + at, riff.begin() + at + whole);
        }
        at += whole;
    }
    std::vector<uint8_t> out = {'R', 'I', 'F', 'F', 0, 0, 0, 0, 'W', 'E', 'B', 'P', 'V', 'P', '8', 'X'};
    PutLE32(out, 10);
    out.push_back(static_cast<uint8_t>(0x20 | (alpha ? 0x10 : 0)));   // ICC, alpha
    out.insert(out.end(), {0, 0, 0});
    const uint32_t w1 = static_cast<uint32_t>(width - 1), h1 = static_cast<uint32_t>(height - 1);
    out.insert(out.end(), {uint8_t(w1), uint8_t(w1 >> 8), uint8_t(w1 >> 16), uint8_t(h1), uint8_t(h1 >> 8), uint8_t(h1 >> 16)});
    out.insert(out.end(), {'I', 'C', 'C', 'P'});
    PutLE32(out, static_cast<uint32_t>(icc->size()));
    out.insert(out.end(), icc->begin(), icc->end());
    if (icc->size() & 1) out.push_back(0);
    out.insert(out.end(), body.begin(), body.end());
    SetLE32(out, 4, static_cast<uint32_t>(out.size() - 8));
    return out;
}

// The platform's JPEG with every ICC_PROFILE APP2 it wrote taken out, and
// `icc` spliced in after the JFIF / Exif header when given: an untagged
// file is sRGB to Magerie's decode, and the encoders differ in what they
// embed.
std::vector<uint8_t> TagJpeg(const std::vector<uint8_t>& jpeg, const std::vector<uint8_t>* icc) {
    if (jpeg.size() < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8) return {};
    std::vector<uint8_t> head = {0xFF, 0xD8}, rest;
    size_t at = 2;
    bool leading = true;   // still in the APP0 / APP1 run after SOI
    while (at + 4 <= jpeg.size() && jpeg[at] == 0xFF) {
        const uint8_t marker = jpeg[at + 1];
        if (marker == 0xDA) break;   // start of scan: the rest is copied whole
        const size_t len = (static_cast<size_t>(jpeg[at + 2]) << 8) | jpeg[at + 3];
        if (len < 2 || at + 2 + len > jpeg.size()) return {};
        const bool iccSegment = marker == 0xE2 && len >= 16 && std::memcmp(&jpeg[at + 4], "ICC_PROFILE\0", 12) == 0;
        if (leading && marker != 0xE0 && marker != 0xE1) leading = false;
        if (!iccSegment) {
            std::vector<uint8_t>& to = leading ? head : rest;
            to.insert(to.end(), jpeg.begin() + at, jpeg.begin() + at + 2 + len);
        }
        at += 2 + len;
    }
    std::vector<uint8_t> out = std::move(head);
    if (icc) {
        if (icc->size() > 65535 - 16) return {};
        const size_t len = 2 + 14 + icc->size();
        out.insert(out.end(), {0xFF, 0xE2, uint8_t(len >> 8), uint8_t(len)});
        const char tag[] = "ICC_PROFILE";
        out.insert(out.end(), tag, tag + 12);   // with its NUL
        out.push_back(1);                       // segment 1
        out.push_back(1);                       // of 1
        out.insert(out.end(), icc->begin(), icc->end());
    }
    out.insert(out.end(), rest.begin(), rest.end());
    out.insert(out.end(), jpeg.begin() + at, jpeg.end());
    return out;
}

}  // namespace

bool EncodeStraightRGBA8(const uint8_t* rgba, size_t length, int width, int height,
                         const std::string& format, int quality, const std::string& colorSpace,
                         StraightEncoded& out) {
    out = StraightEncoded();
    if (format != "png" && format != "jpeg" && format != "tiff" && format != "webp") {
        out.error = "\"" + format + "\" is not a format Magerie writes: png, jpeg, tiff or webp.";
        return false;
    }
    if (colorSpace != "srgb" && colorSpace != "display-p3") {
        out.error = "\"" + colorSpace + "\" is not a colour space Magerie tags: srgb or display-p3.";
        return false;
    }
    const int maxSide = format == "webp" ? 16383 : kStraightEncodeMaxSide;
    if (width < 1 || height < 1 || width > maxSide || height > maxSide) {
        out.error = "A " + format + " is 1 to " + std::to_string(maxSide) + " pixels a side; this one is " +
                    std::to_string(width) + "x" + std::to_string(height) + ".";
        return false;
    }
    const size_t pixels = static_cast<size_t>(width) * static_cast<size_t>(height);
    if (!rgba || length != pixels * 4) {
        out.error = "rgba holds " + std::to_string(length) + " bytes; a " + std::to_string(width) + "x" +
                    std::to_string(height) + " picture is " + std::to_string(pixels * 4) + ".";
        return false;
    }
    const std::vector<uint8_t> p3 = colorSpace == "display-p3" ? BuildDisplayP3Profile() : std::vector<uint8_t>();
    const std::vector<uint8_t>* icc = p3.empty() ? nullptr : &p3;

    if (format == "png") {
        out.bytes = EncodeStraightRGBAToPng(rgba, width, height, icc);
    } else if (format == "tiff") {
        out.bytes = WriteTiff(rgba, width, height, icc);
    } else if (format == "webp") {
        out.bytes = WriteWebp(rgba, width, height, icc);
    } else {
        size_t notOpaque = 0;
        if (!Opaque(rgba, pixels, &notOpaque)) {
            out.error = "A JPEG stores no transparency; " + std::to_string(notOpaque) +
                        (notOpaque == 1 ? " pixel is" : " pixels are") + " not opaque.";
            return false;
        }
        // Opaque, so straight and premultiplied are the same bytes.
        out.bytes = TagJpeg(EncodeRGBAToJpeg(rgba, width, height, quality < 1 ? 1 : quality > 100 ? 100 : quality), icc);
    }
    if (out.bytes.empty()) {
        out.error = "The " + format + " encoder failed.";
        return false;
    }
    return true;
}

}  // namespace magerie
