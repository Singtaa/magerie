// EncodeRGBAToJpeg through WIC (renderer/PngEncoder.h), for compact
// previews such as the MCP read_output thumbnail. PNG is encoded in core,
// the same bytes on every platform (src/core/renderer/PngEncoder.cpp).

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "renderer/PngEncoder.h"
#include "platform/windows/WicFactory.h"

#include <windows.h>
#include <wincodec.h>
#include <wrl/client.h>

#include <cstring>

using Microsoft::WRL::ComPtr;

namespace magerie {

std::vector<uint8_t> EncodeRGBAToJpeg(const uint8_t* rgba, int width, int height, int quality) {
    if (!rgba || width <= 0 || height <= 0) return {};
    if (quality < 1) quality = 1;
    if (quality > 100) quality = 100;

    IWICImagingFactory* wic = ThreadWicFactory();
    if (!wic) return {};

    // JPEG has no alpha — pack into 24bppBGR (drop A, swap R/B).
    const size_t pixelCount = static_cast<size_t>(width) * static_cast<size_t>(height);
    std::vector<uint8_t> bgr(pixelCount * 3);
    for (size_t i = 0; i < pixelCount; ++i) {
        bgr[i * 3 + 0] = rgba[i * 4 + 2];  // B from R
        bgr[i * 3 + 1] = rgba[i * 4 + 1];  // G
        bgr[i * 3 + 2] = rgba[i * 4 + 0];  // R from B
    }

    ComPtr<IStream> memStream;
    if (FAILED(::CreateStreamOnHGlobal(nullptr, TRUE, memStream.GetAddressOf()))) {
        return {};
    }

    ComPtr<IWICBitmapEncoder> encoder;
    if (FAILED(wic->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, &encoder))) return {};
    if (FAILED(encoder->Initialize(memStream.Get(), WICBitmapEncoderNoCache))) return {};

    // The quality option is set through the frame's property bag before
    // Initialize. ImageQuality is a 0..1 float.
    ComPtr<IWICBitmapFrameEncode> frame;
    ComPtr<IPropertyBag2> propBag;
    if (FAILED(encoder->CreateNewFrame(&frame, propBag.GetAddressOf()))) return {};
    {
        PROPBAG2 option = {};
        option.pstrName = const_cast<LPOLESTR>(L"ImageQuality");
        VARIANT v;
        ::VariantInit(&v);
        v.vt = VT_R4;
        v.fltVal = static_cast<float>(quality) / 100.0f;
        propBag->Write(1, &option, &v);
        ::VariantClear(&v);
    }
    if (FAILED(frame->Initialize(propBag.Get()))) return {};

    if (FAILED(frame->SetSize(static_cast<UINT>(width), static_cast<UINT>(height)))) return {};

    WICPixelFormatGUID pf = GUID_WICPixelFormat24bppBGR;
    if (FAILED(frame->SetPixelFormat(&pf))) return {};

    const UINT stride = static_cast<UINT>(width) * 3;
    if (FAILED(frame->WritePixels(static_cast<UINT>(height), stride,
                                  static_cast<UINT>(bgr.size()), bgr.data()))) {
        return {};
    }
    if (FAILED(frame->Commit())) return {};
    if (FAILED(encoder->Commit())) return {};

    HGLOBAL hMem = nullptr;
    if (FAILED(::GetHGlobalFromStream(memStream.Get(), &hMem)) || !hMem) return {};

    SIZE_T size = ::GlobalSize(hMem);
    void* ptr = ::GlobalLock(hMem);
    if (!ptr || size == 0) {
        if (ptr) ::GlobalUnlock(hMem);
        return {};
    }
    std::vector<uint8_t> out(static_cast<const uint8_t*>(ptr),
                             static_cast<const uint8_t*>(ptr) + size);
    ::GlobalUnlock(hMem);
    return out;
}

} // namespace magerie
