// A picture file's pixels exactly as stored, for a script's pixels({ file })
// (IRenderer::DecodeStoredImage, design v2), split out of D2DRenderer.cpp
// (the #190 shape). WIC decodes and its format converter copies the pixels
// out as straight RGBA, with no colour transform (the import's #790
// conversion is not run): a grey or palette picture expands to RGBA, a
// premultiplied one is divided back, and 16 bits stay 16 for
// renderer/StraightDecode.cpp to round. Its Metal twin is
// platform/apple/shared/MetalRenderer+StoredImage.mm.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include "platform/windows/WicFactory.h"
#include "fs/LongPath.h"
#include <vector>
#include <wincodec.h>

namespace magerie {

namespace {

// The embedded ICC profile's bytes, or none (EXIF colour spaces are not
// profiles: an untagged or EXIF sRGB file reads as sRGB).
std::vector<uint8_t> ProfileOf(IWICImagingFactory* wic, IWICBitmapFrameDecode* frame) {
    UINT count = 0;
    if (FAILED(frame->GetColorContexts(0, nullptr, &count)) || count == 0) return {};
    std::vector<ComPtr<IWICColorContext>> owned(count);
    std::vector<IWICColorContext*> contexts(count);
    for (UINT i = 0; i < count; i++) {
        if (FAILED(wic->CreateColorContext(owned[i].GetAddressOf()))) return {};
        contexts[i] = owned[i].Get();
    }
    if (FAILED(frame->GetColorContexts(count, contexts.data(), &count))) return {};
    for (UINT i = 0; i < count; i++) {
        WICColorContextType type = WICColorContextUninitialized;
        if (FAILED(contexts[i]->GetType(&type)) || type != WICColorContextProfile) continue;
        UINT size = 0;
        if (FAILED(contexts[i]->GetProfileBytes(0, nullptr, &size)) || size == 0) return {};
        std::vector<uint8_t> icc(size);
        if (FAILED(contexts[i]->GetProfileBytes(size, icc.data(), &size))) return {};
        icc.resize(size);
        return icc;
    }
    return {};
}

bool IsCMYK(const WICPixelFormatGUID& f) {
    return IsEqualGUID(f, GUID_WICPixelFormat32bppCMYK) || IsEqualGUID(f, GUID_WICPixelFormat64bppCMYK) ||
           IsEqualGUID(f, GUID_WICPixelFormat40bppCMYKAlpha) || IsEqualGUID(f, GUID_WICPixelFormat80bppCMYKAlpha);
}

}  // namespace

bool D2DRenderer::DecodeStoredImage(const std::string& path, int maxSide, StoredImage& out) {
    out = StoredImage();
    out.failure = StoredImage::Failure::NotAPicture;
    // Runs on any thread: the thread's own factory (WicFactory.h).
    ComPtr<IWICImagingFactory> wic = ThreadWicFactory();
    if (!wic) {
        out.failure = StoredImage::Failure::Failed;
        return false;
    }
    ComPtr<IWICBitmapDecoder> decoder;
    if (FAILED(wic->CreateDecoderFromFilename(OsWidePath(path).c_str(), nullptr, GENERIC_READ,
                                              WICDecodeMetadataCacheOnLoad, decoder.GetAddressOf()))) return false;
    ComPtr<IWICBitmapFrameDecode> frame;
    if (FAILED(decoder->GetFrame(0, frame.GetAddressOf()))) return false;

    UINT w = 0, h = 0;
    if (FAILED(frame->GetSize(&w, &h)) || w == 0 || h == 0) {
        out.failure = StoredImage::Failure::Failed;
        return false;
    }
    // The header's size: a picture past maxSide is refused before a pixel is
    // decoded (WIC decodes at CopyPixels).
    if (w > static_cast<UINT>(maxSide) || h > static_cast<UINT>(maxSide)) {
        out.width = static_cast<int>(w);
        out.height = static_cast<int>(h);
        out.orientation = WicOrientationOf(frame.Get());   // the words give the shown size
        out.failure = StoredImage::Failure::TooBig;
        return false;
    }
    if (static_cast<uint64_t>(w) * h * 8 > 0xFFFFFFFFull) {   // CopyPixels takes a UINT size
        out.failure = StoredImage::Failure::Failed;
        return false;
    }
    WICPixelFormatGUID format = {};
    if (FAILED(frame->GetPixelFormat(&format))) return false;
    if (IsCMYK(format)) {
        out.failure = StoredImage::Failure::ColourModel;
        out.model = "CMYK";
        return false;
    }
    // Bits a channel and how they count, from the format's own description.
    bool sixteen = false;
    ComPtr<IWICComponentInfo> info;
    ComPtr<IWICPixelFormatInfo2> pf;
    if (SUCCEEDED(wic->CreateComponentInfo(format, info.GetAddressOf())) && SUCCEEDED(info.As(&pf))) {
        WICPixelFormatNumericRepresentation numeric = WICPixelFormatNumericRepresentationUnspecified;
        UINT bpp = 0, channels = 0;
        pf->GetNumericRepresentation(&numeric);
        pf->GetBitsPerPixel(&bpp);
        pf->GetChannelCount(&channels);
        if (numeric == WICPixelFormatNumericRepresentationFloat || numeric == WICPixelFormatNumericRepresentationFixed) {
            out.failure = StoredImage::Failure::Float;
            return false;
        }
        sixteen = numeric != WICPixelFormatNumericRepresentationIndexed && channels > 0 && bpp / channels > 8;
    }

    ComPtr<IWICFormatConverter> converter;
    const WICPixelFormatGUID target = sixteen ? GUID_WICPixelFormat64bppRGBA : GUID_WICPixelFormat32bppRGBA;
    if (FAILED(wic->CreateFormatConverter(converter.GetAddressOf())) ||
        FAILED(converter->Initialize(frame.Get(), target, WICBitmapDitherTypeNone, nullptr, 0.0f, WICBitmapPaletteTypeCustom))) {
        out.failure = StoredImage::Failure::Failed;
        return false;
    }
    const size_t pixels = static_cast<size_t>(w) * h;
    HRESULT hr = E_FAIL;
    if (sixteen) {
        out.rgba16.resize(pixels * 4);
        hr = converter->CopyPixels(nullptr, w * 8, static_cast<UINT>(pixels * 8), reinterpret_cast<BYTE*>(out.rgba16.data()));
    } else {
        out.rgba8.resize(pixels * 4);
        hr = converter->CopyPixels(nullptr, w * 4, static_cast<UINT>(pixels * 4), out.rgba8.data());
    }
    if (FAILED(hr)) {
        out.rgba8.clear();
        out.rgba16.clear();
        out.failure = StoredImage::Failure::Failed;
        return false;
    }
    out.width = static_cast<int>(w);
    out.height = static_cast<int>(h);
    out.orientation = WicOrientationOf(frame.Get());
    out.icc = ProfileOf(wic.Get(), frame.Get());
    out.failure = StoredImage::Failure::None;
    return true;
}

}  // namespace magerie
