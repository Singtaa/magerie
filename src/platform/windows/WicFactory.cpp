// Per-thread WIC factory, and the EXIF orientation every import applies
// (#1372). Contracts and history in WicFactory.h.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "platform/windows/WicFactory.h"

#include <windows.h>
#include <initializer_list>
#include <propidl.h>
#include <wincodec.h>

namespace magerie {

IWICImagingFactory* ThreadWicFactory() {
    thread_local IWICImagingFactory* factory = nullptr;
    if (factory) return factory;

    // A thread with no apartment joins the MTA, the right model for workers.
    // One already initialized (the main STA) returns RPC_E_CHANGED_MODE, which
    // means COM is live here already. S_FALSE means this thread was already in
    // the MTA. Never paired with CoUninitialize: see the header.
    const HRESULT initHr = ::CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(initHr) && initHr != RPC_E_CHANGED_MODE) return nullptr;

    IWICImagingFactory* f = nullptr;
    if (FAILED(::CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
                                  IID_PPV_ARGS(&f)))) {
        return nullptr;   // not cached: a later call retries
    }
    factory = f;   // +1 reference intentionally leaked (no atexit Release)
    return factory;
}

int WicOrientationOf(IWICBitmapFrameDecode* frame) {
    Microsoft::WRL::ComPtr<IWICMetadataQueryReader> reader;
    if (!frame || FAILED(frame->GetMetadataQueryReader(reader.GetAddressOf()))) return 1;
    for (const wchar_t* name : {L"System.Photo.Orientation", L"/app1/ifd/{ushort=274}", L"/ifd/{ushort=274}"}) {
        PROPVARIANT v;
        PropVariantInit(&v);
        int o = 0;
        if (SUCCEEDED(reader->GetMetadataByName(name, &v))) {
            if (v.vt == VT_UI2) o = v.uiVal;
            else if (v.vt == VT_UI4) o = static_cast<int>(v.ulVal);
        }
        PropVariantClear(&v);
        if (o >= 1 && o <= 8) return o;
    }
    return 1;
}

Microsoft::WRL::ComPtr<IWICBitmapSource> OrientedWicSource(IWICImagingFactory* wic, IWICBitmapFrameDecode* frame,
                                                           IWICBitmapSource* source) {
    Microsoft::WRL::ComPtr<IWICBitmapSource> out(source);
    const int o = WicOrientationOf(frame);
    if (o == 1 || !wic || !source) return out;
    // Each tag as one or two single steps, rotation (clockwise) first: one
    // flag per FlipRotator, so no reading of how WIC orders a combined
    // rotate-and-flip is needed. 5 is the transpose, 7 the transverse; the
    // same eight cases as renderer/StraightDecode.cpp's SourceOf.
    WICBitmapTransformOptions steps[2] = {WICBitmapTransformRotate0, WICBitmapTransformRotate0};
    switch (o) {
    case 2: steps[0] = WICBitmapTransformFlipHorizontal; break;
    case 3: steps[0] = WICBitmapTransformRotate180; break;
    case 4: steps[0] = WICBitmapTransformFlipVertical; break;
    case 5: steps[0] = WICBitmapTransformRotate90; steps[1] = WICBitmapTransformFlipHorizontal; break;
    case 6: steps[0] = WICBitmapTransformRotate90; break;
    case 7: steps[0] = WICBitmapTransformRotate270; steps[1] = WICBitmapTransformFlipHorizontal; break;
    case 8: steps[0] = WICBitmapTransformRotate270; break;
    default: return out;
    }
    // A FlipRotator asks its source pixel by pixel, and a decoder answers by
    // scanline, so straight off the decoder a turn costs n^2 (the WIC docs'
    // warning). Cache the pixels once and turn the copy.
    Microsoft::WRL::ComPtr<IWICBitmap> cached;
    if (FAILED(wic->CreateBitmapFromSource(source, WICBitmapCacheOnLoad, cached.GetAddressOf()))) return out;
    Microsoft::WRL::ComPtr<IWICBitmapSource> turned = cached;
    for (WICBitmapTransformOptions step : steps) {
        if (step == WICBitmapTransformRotate0) continue;
        Microsoft::WRL::ComPtr<IWICBitmapFlipRotator> rotator;
        if (FAILED(wic->CreateBitmapFlipRotator(rotator.GetAddressOf())) ||
            FAILED(rotator->Initialize(turned.Get(), step))) return out;
        turned = rotator;
    }
    return turned;
}

} // namespace magerie
