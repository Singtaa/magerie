#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "platform/windows/WindowsAnimatedImage.h"
#include "platform/windows/WicFactory.h"
#include "renderer/libdeflate/libdeflate.h"

#include <windows.h>
#include <wincodec.h>
#include <wrl/client.h>
#include <webp/demux.h>

#include <algorithm>
#include <cstring>

namespace magerie {

using Microsoft::WRL::ComPtr;

namespace {

double PlayedDelayMs(double ms) { return ms <= 10.0 ? 100.0 : ms; }

uint32_t BE32(const uint8_t* p) { return (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | p[3]; }
uint16_t BE16(const uint8_t* p) { return uint16_t((p[0] << 8) | p[1]); }

void PutBE32(std::vector<uint8_t>& out, uint32_t v) {
    out.push_back(uint8_t(v >> 24)); out.push_back(uint8_t(v >> 16));
    out.push_back(uint8_t(v >> 8));  out.push_back(uint8_t(v));
}

void PutChunk(std::vector<uint8_t>& out, const char type[4], const uint8_t* data, size_t n) {
    PutBE32(out, uint32_t(n));
    const size_t at = out.size();
    out.insert(out.end(), type, type + 4);
    if (n) out.insert(out.end(), data, data + n);
    PutBE32(out, libdeflate_crc32(0, out.data() + at, n + 4));
}

struct ApngFrame {
    uint32_t w = 0, h = 0, x = 0, y = 0;
    uint16_t delayNum = 0, delayDen = 0;
    uint8_t dispose = 0, blend = 0;
    std::vector<uint8_t> zdata;   // the frame's IDAT / fdAT payloads, joined
};

// One frame as tightly packed 32bppPBGRA, converted to sRGB first (#790).
bool DecodeFramePBGRA(IWICImagingFactory* wic, IWICBitmapFrameDecode* frame, DecodedImage& out) {
    ComPtr<IWICBitmapSource> srgbSource = SRGBSourceForFrame(wic, frame);
    ComPtr<IWICFormatConverter> converter;
    if (FAILED(wic->CreateFormatConverter(converter.GetAddressOf()))) return false;
    if (FAILED(converter->Initialize(srgbSource.Get(), GUID_WICPixelFormat32bppPBGRA,
                                     WICBitmapDitherTypeNone, nullptr, 0.0f, WICBitmapPaletteTypeMedianCut))) {
        return false;
    }
    UINT w = 0, h = 0;
    if (FAILED(converter->GetSize(&w, &h)) || w == 0 || h == 0) return false;
    out.width = (int)w;
    out.height = (int)h;
    out.pixels.resize((size_t)w * h * 4);
    if (FAILED(converter->CopyPixels(nullptr, w * 4, (UINT)out.pixels.size(), out.pixels.data()))) {
        out = {};
        return false;
    }
    return true;
}

// An unsigned integer metadata item (GIF stores them as UI1 or UI2).
bool ReadMetadataUInt(IWICMetadataQueryReader* reader, const wchar_t* name, UINT& out) {
    if (!reader) return false;
    PROPVARIANT v;
    PropVariantInit(&v);
    bool ok = false;
    if (SUCCEEDED(reader->GetMetadataByName(name, &v))) {
        if (v.vt == VT_UI1) { out = v.bVal; ok = true; }
        else if (v.vt == VT_UI2) { out = v.uiVal; ok = true; }
        else if (v.vt == VT_UI4) { out = v.ulVal; ok = true; }
    }
    PropVariantClear(&v);
    return ok;
}

// One standalone PNG (an APNG frame rebuilt as a still) through WIC.
bool DecodePngBytes(IWICImagingFactory* wic, const std::vector<uint8_t>& png, DecodedImage& out) {
    ComPtr<IWICStream> stream;
    ComPtr<IWICBitmapDecoder> decoder;
    ComPtr<IWICBitmapFrameDecode> frame;
    return SUCCEEDED(wic->CreateStream(stream.GetAddressOf())) &&
           SUCCEEDED(stream->InitializeFromMemory(const_cast<uint8_t*>(png.data()), static_cast<DWORD>(png.size()))) &&
           SUCCEEDED(wic->CreateDecoderFromStream(stream.Get(), nullptr, WICDecodeMetadataCacheOnLoad, decoder.GetAddressOf())) &&
           SUCCEEDED(decoder->GetFrame(0, frame.GetAddressOf())) &&
           DecodeFramePBGRA(wic, frame.Get(), out);
}

// false: not a WebP, WIC decodes it.
bool DecodeWebPFrames(const uint8_t* data, size_t length, int maxFrames, std::vector<AnimatedImageFrame>& out) {
    if (length < 12 || std::memcmp(data, "RIFF", 4) != 0 || std::memcmp(data + 8, "WEBP", 4) != 0) return false;
    WebPAnimDecoderOptions options;
    if (!WebPAnimDecoderOptionsInit(&options)) return false;
    options.color_mode = MODE_bgrA;
    options.use_threads = 0;
    const WebPData webp = { data, length };
    WebPAnimDecoder* decoder = WebPAnimDecoderNew(&webp, &options);
    if (!decoder) return true;   // a WebP libwebp cannot read: no frames
    WebPAnimInfo info;
    if (WebPAnimDecoderGetInfo(decoder, &info)) {
        const size_t bytes = size_t(info.canvas_width) * info.canvas_height * 4;
        int previousMs = 0;
        while (int(out.size()) < maxFrames && WebPAnimDecoderHasMoreFrames(decoder)) {
            uint8_t* canvas = nullptr;
            int timestampMs = 0;
            if (!WebPAnimDecoderGetNext(decoder, &canvas, &timestampMs)) break;
            AnimatedImageFrame f;
            f.image.width = int(info.canvas_width);
            f.image.height = int(info.canvas_height);
            f.image.pixels.assign(canvas, canvas + bytes);
            f.delayMs = PlayedDelayMs(timestampMs - previousMs);
            previousMs = timestampMs;
            out.push_back(std::move(f));
        }
    }
    WebPAnimDecoderDelete(decoder);
    return true;
}

// false: not an animated PNG, WIC decodes it.
bool DecodeApngFrames(IWICImagingFactory* wic, const uint8_t* data, size_t length, int maxFrames,
                      std::vector<AnimatedImageFrame>& out) {
    static const uint8_t kSignature[8] = { 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A };
    if (length < 8 || std::memcmp(data, kSignature, 8) != 0) return false;

    std::vector<uint8_t> ihdr;
    std::vector<uint8_t> shared;   // PLTE, tRNS, colour chunks: raw, before the image data
    std::vector<ApngFrame> frames;
    bool animated = false, imageDataSeen = false;
    for (size_t at = 8; at + 12 <= length;) {
        const uint32_t n = BE32(data + at);
        if (n > length - at - 12) break;
        const uint8_t* type = data + at + 4;
        const uint8_t* body = data + at + 8;
        const auto is = [type](const char* t) { return std::memcmp(type, t, 4) == 0; };
        if (is("IHDR") && n == 13) {
            ihdr.assign(body, body + n);
        } else if (is("acTL")) {
            animated = true;
        } else if (is("fcTL") && n >= 26) {
            ApngFrame f;
            f.w = BE32(body + 4); f.h = BE32(body + 8);
            f.x = BE32(body + 12); f.y = BE32(body + 16);
            f.delayNum = BE16(body + 20); f.delayDen = BE16(body + 22);
            f.dispose = body[24]; f.blend = body[25];
            frames.push_back(std::move(f));
        } else if (is("IDAT")) {
            imageDataSeen = true;
            // IDAT is frame 0 only when an fcTL came first; else a still default image.
            if (!frames.empty()) frames.back().zdata.insert(frames.back().zdata.end(), body, body + n);
        } else if (is("fdAT") && n > 4) {
            if (!frames.empty()) frames.back().zdata.insert(frames.back().zdata.end(), body + 4, body + n);
        } else if (is("IEND")) {
            break;
        } else if (!imageDataSeen) {
            shared.insert(shared.end(), data + at, data + at + 12 + n);
        }
        at += 12 + size_t(n);
    }
    if (!animated || ihdr.empty() || frames.empty()) return false;

    const uint32_t canvasW = BE32(ihdr.data()), canvasH = BE32(ihdr.data() + 4);
    if (canvasW == 0 || canvasH == 0 || uint64_t(canvasW) * canvasH > (1ull << 28)) return true;
    std::vector<uint8_t> canvas(size_t(canvasW) * canvasH * 4, 0);
    std::vector<uint8_t> beforeFrame;
    for (size_t i = 0; i < frames.size() && int(out.size()) < maxFrames; i++) {
        const ApngFrame& f = frames[i];
        if (f.w == 0 || f.h == 0 || f.w > canvasW || f.h > canvasH ||
            f.x > canvasW - f.w || f.y > canvasH - f.h || f.zdata.empty()) break;

        std::vector<uint8_t> png(kSignature, kSignature + 8);
        std::vector<uint8_t> header = ihdr;
        header[0] = uint8_t(f.w >> 24); header[1] = uint8_t(f.w >> 16); header[2] = uint8_t(f.w >> 8); header[3] = uint8_t(f.w);
        header[4] = uint8_t(f.h >> 24); header[5] = uint8_t(f.h >> 16); header[6] = uint8_t(f.h >> 8); header[7] = uint8_t(f.h);
        PutChunk(png, "IHDR", header.data(), header.size());
        png.insert(png.end(), shared.begin(), shared.end());
        PutChunk(png, "IDAT", f.zdata.data(), f.zdata.size());
        PutChunk(png, "IEND", nullptr, 0);
        DecodedImage part;
        if (!DecodePngBytes(wic, png, part) || uint32_t(part.width) != f.w || uint32_t(part.height) != f.h) break;

        // Dispose "previous" on the first frame acts as "background" (APNG spec).
        const uint8_t dispose = (f.dispose == 2 && i == 0) ? 1 : f.dispose;
        if (dispose == 2) beforeFrame = canvas;
        for (uint32_t y = 0; y < f.h; y++) {
            const uint8_t* s = &part.pixels[size_t(y) * f.w * 4];
            uint8_t* d = &canvas[(size_t(f.y + y) * canvasW + f.x) * 4];
            if (f.blend == 0) {
                std::memcpy(d, s, size_t(f.w) * 4);
                continue;
            }
            for (uint32_t x = 0; x < f.w; x++, s += 4, d += 4) {
                const unsigned inv = 255u - s[3];
                for (int c = 0; c < 4; c++) d[c] = uint8_t(s[c] + (d[c] * inv + 127u) / 255u);
            }
        }

        AnimatedImageFrame frame;
        frame.image.width = int(canvasW);
        frame.image.height = int(canvasH);
        frame.image.pixels = canvas;
        const double den = f.delayDen ? f.delayDen : 100.0;
        frame.delayMs = PlayedDelayMs(f.delayNum * 1000.0 / den);
        out.push_back(std::move(frame));

        if (dispose == 1) {
            for (uint32_t y = 0; y < f.h; y++)
                std::fill_n(&canvas[(size_t(f.y + y) * canvasW + f.x) * 4], size_t(f.w) * 4, uint8_t(0));
        } else if (dispose == 2) {
            canvas.swap(beforeFrame);
        }
    }
    return true;
}

} // namespace

std::vector<AnimatedImageFrame> DecodeAnimatedImage(const uint8_t* data, size_t length, int maxFrames) {
    std::vector<AnimatedImageFrame> frames;
    if (!data || length == 0 || maxFrames <= 0) return frames;
    if (DecodeWebPFrames(data, length, maxFrames, frames)) return frames;

    ComPtr<IWICImagingFactory> wic = ThreadWicFactory();
    if (!wic) return frames;
    if (DecodeApngFrames(wic.Get(), data, length, maxFrames, frames)) return frames;
    ComPtr<IWICStream> stream;
    if (FAILED(wic->CreateStream(stream.GetAddressOf()))) return frames;
    if (FAILED(stream->InitializeFromMemory(const_cast<uint8_t*>(data), static_cast<DWORD>(length)))) return frames;
    ComPtr<IWICBitmapDecoder> decoder;
    if (FAILED(wic->CreateDecoderFromStream(stream.Get(), nullptr, WICDecodeMetadataCacheOnLoad,
                                            decoder.GetAddressOf()))) {
        return frames;
    }
    UINT count = 0;
    if (FAILED(decoder->GetFrameCount(&count)) || count == 0) return frames;
    const UINT take = std::min<UINT>(count, (UINT)maxFrames);
    GUID container = {};
    decoder->GetContainerFormat(&container);

    if (container != GUID_ContainerFormatGif) {
        // Every other container's frames are whole images, as ImageIO returns
        // them (WebP and APNG took their own paths above).
        for (UINT i = 0; i < take; i++) {
            ComPtr<IWICBitmapFrameDecode> frame;
            if (FAILED(decoder->GetFrame(i, frame.GetAddressOf()))) continue;
            AnimatedImageFrame f;
            if (DecodeFramePBGRA(wic.Get(), frame.Get(), f.image)) frames.push_back(std::move(f));
        }
        return frames;
    }

    // A GIF frame is a sub-rectangle of the logical screen, drawn over what
    // the previous frame's disposal left; each output frame is the whole
    // screen, as ImageIO and browsers play it. The background colour is
    // ignored (transparent), as browsers do.
    ComPtr<IWICMetadataQueryReader> containerMeta;
    decoder->GetMetadataQueryReader(containerMeta.GetAddressOf());
    UINT screenW = 0, screenH = 0;
    ReadMetadataUInt(containerMeta.Get(), L"/logscrdesc/Width", screenW);
    ReadMetadataUInt(containerMeta.Get(), L"/logscrdesc/Height", screenH);

    std::vector<uint8_t> screen;
    std::vector<uint8_t> beforeFrame;
    for (UINT i = 0; i < take; i++) {
        ComPtr<IWICBitmapFrameDecode> frame;
        if (FAILED(decoder->GetFrame(i, frame.GetAddressOf()))) break;
        DecodedImage part;
        if (!DecodeFramePBGRA(wic.Get(), frame.Get(), part)) break;
        ComPtr<IWICMetadataQueryReader> meta;
        frame->GetMetadataQueryReader(meta.GetAddressOf());
        UINT left = 0, top = 0, delayCs = 0, disposal = 0;
        ReadMetadataUInt(meta.Get(), L"/imgdesc/Left", left);
        ReadMetadataUInt(meta.Get(), L"/imgdesc/Top", top);
        ReadMetadataUInt(meta.Get(), L"/grctlext/Delay", delayCs);
        ReadMetadataUInt(meta.Get(), L"/grctlext/Disposal", disposal);

        if (screen.empty()) {
            if (screenW == 0 || screenH == 0) { screenW = (UINT)part.width; screenH = (UINT)part.height; }
            screen.assign((size_t)screenW * screenH * 4, 0);
        }
        // Disposal 3 (restore to previous) puts back the screen as it was
        // before this frame drew.
        if (disposal == 3) beforeFrame = screen;

        // Source-over, premultiplied (GIF alpha is 0 or 255, so this copies
        // opaque pixels and keeps the screen under transparent ones).
        const UINT x1 = std::min<UINT>(screenW, left + (UINT)part.width);
        const UINT y1 = std::min<UINT>(screenH, top + (UINT)part.height);
        for (UINT y = top; y < y1; y++) {
            const uint8_t* s = &part.pixels[((size_t)(y - top) * part.width) * 4];
            uint8_t* d = &screen[((size_t)y * screenW + left) * 4];
            for (UINT x = left; x < x1; x++, s += 4, d += 4) {
                const unsigned inv = 255u - s[3];
                for (int c = 0; c < 4; c++) d[c] = (uint8_t)(s[c] + (d[c] * inv + 127u) / 255u);
            }
        }

        AnimatedImageFrame f;
        f.image.width = (int)screenW;
        f.image.height = (int)screenH;
        f.image.pixels = screen;
        // Delay is in 1/100 s; 10 ms or less plays as 100 ms (ImageIO and
        // browsers do the same).
        const double ms = delayCs * 10.0;
        f.delayMs = ms <= 10.0 ? 100.0 : ms;
        frames.push_back(std::move(f));

        if (disposal == 2) {
            // Restore to background: clear the frame's rectangle.
            for (UINT y = top; y < y1; y++) {
                if (x1 > left) std::fill_n(&screen[((size_t)y * screenW + left) * 4], (size_t)(x1 - left) * 4, (uint8_t)0);
            }
        } else if (disposal == 3) {
            screen.swap(beforeFrame);
        }
    }
    return frames;
}

} // namespace magerie
