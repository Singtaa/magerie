#pragma once

#include <cstdint>
#include <vector>

namespace magerie {

/**
 * Encode an RGBA8 pixel buffer as PNG. Returns the PNG-formatted bytes
 * suitable for writing to disk or storing in a blob. Returns an empty
 * vector on failure (allocation, malformed input, platform unsupported).
 *
 * The input layout is row-major, top-to-bottom, with 4 bytes per pixel
 * (R, G, B, A), PREMULTIPLIED as a texture readback gives it. The buffer
 * must be at least `width * height * 4` bytes.
 *
 * One implementation for every platform (PngEncoder.cpp): the same pixels
 * give the same bytes on the Mac and on Windows. RGB when every alpha is
 * 255, else straight-alpha RGBA, which every decoder premultiplies back to
 * exactly these bytes. Any thread.
 */
std::vector<uint8_t> EncodeRGBAToPng(const uint8_t* rgba, int width, int height);

/**
 * Encode STRAIGHT RGBA8 as PNG, every sample as given: no division, so a
 * colour under a low alpha is kept (design v2, renderer/StraightEncode.h).
 * RGB when every alpha is 255, else RGBA. With `icc`, an iCCP chunk holding
 * that profile in place of the sRGB chunk. Any thread.
 */
std::vector<uint8_t> EncodeStraightRGBAToPng(const uint8_t* rgba, int width, int height,
                                             const std::vector<uint8_t>* icc = nullptr);

/**
 * Encode a mask as a 1-bit indexed PNG: `mask` is width * height bytes,
 * nonzero = set. Index 0 is transparent black and index 1 opaque black, so
 * a decoder gives RGBA (0,0,0,0) and (0,0,0,255), premultiplied as they
 * are: a timelapse masked patch's eraser. Any thread.
 */
std::vector<uint8_t> EncodeMaskToPng(const uint8_t* mask, int width, int height);

/**
 * Encode an RGBA8 pixel buffer as JPEG. Same input layout as EncodeRGBAToPng.
 * `quality` is 1..100 (higher = better/larger); values outside the range are
 * clamped. JPEG has no alpha channel — the alpha is dropped (the RGB is taken
 * as-is, which for premultiplied input darkens semi-transparent pixels). Used
 * for compact, token-budget-friendly previews (e.g. the MCP read_output
 * thumbnail, where PNG of high-entropy content overruns the client's limit).
 *
 * Returns an empty vector on failure / unsupported platform.
 * Implementation lives per-platform under src/platform/<platform>/.
 */
std::vector<uint8_t> EncodeRGBAToJpeg(const uint8_t* rgba, int width, int height, int quality);

} // namespace magerie
