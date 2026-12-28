// An image file's size from its header (#1084: a drop sizes its node with no
// decode), split out of D2DRenderer.cpp (the #190 shape). Its Metal twin is
// platform/apple/shared/MetalRenderer+ImageProbe.mm.

#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"
#include "platform/windows/WicFactory.h"
#include "fs/LongPath.h"
#include <wincodec.h>

namespace magerie {

bool D2DRenderer::ProbeImageSize(const std::string& path, int& width, int& height) {
    width = height = 0;
    // The frame's size, as the decoders' converter reports it; WIC reads the
    // header (and the orientation tag) for it and decodes no pixels.
    ComPtr<IWICImagingFactory> wicFactory = ThreadWicFactory();
    if (!wicFactory) return false;
    ComPtr<IWICBitmapDecoder> decoder;
    if (FAILED(wicFactory->CreateDecoderFromFilename(OsWidePath(path).c_str(), nullptr, GENERIC_READ,
                                                     WICDecodeMetadataCacheOnDemand, decoder.GetAddressOf()))) return false;
    ComPtr<IWICBitmapFrameDecode> frame;
    if (FAILED(decoder->GetFrame(0, frame.GetAddressOf()))) return false;
    UINT w = 0, h = 0;
    if (FAILED(frame->GetSize(&w, &h)) || w == 0 || h == 0) return false;
    // The shown size: a quarter turn (tags 5 to 8) swaps the sides, as the
    // import turns the pixels (#1372).
    const bool turned = WicOrientationOf(frame.Get()) >= 5;
    width = (int)(turned ? h : w);
    height = (int)(turned ? w : h);
    return true;
}

} // namespace magerie
