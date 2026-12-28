// A picture file's pixels exactly as stored, for a script's pixels({ file })
// (IRenderer::DecodeStoredImage, design v2), split out of MetalRenderer.mm
// (the #190 shape). ImageIO decodes; vImage copies the pixels out as
// straight RGBA in the file's OWN colour space, so nothing is converted: a
// grey or palette picture expands to RGBA, a premultiplied TIFF is divided
// back, bits under 8 scale up exactly, and 16 bits stay 16 for
// renderer/StraightDecode.cpp to round. Its D2D twin is
// platform/windows/D2DRenderer+StoredImage.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import <Accelerate/Accelerate.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>

namespace magerie {

namespace {

// `image`'s pixels into `out` at `bits` (8 or 16) a channel in `space`, alpha
// last and straight: `channels` 4 (RGBA) or 2 (grey and alpha). False when
// vImage cannot convert it.
bool CopyOut(CGImageRef image, CGColorSpaceRef space, int channels, int bits, std::vector<uint8_t>& out, size_t& rowBytes) {
    vImage_CGImageFormat format = {};
    format.bitsPerComponent = static_cast<uint32_t>(bits);
    format.bitsPerPixel = static_cast<uint32_t>(bits * channels);
    format.colorSpace = space;
    format.bitmapInfo = static_cast<CGBitmapInfo>(kCGImageAlphaLast) | (bits == 16 ? kCGBitmapByteOrder16Host : kCGBitmapByteOrderDefault);
    format.renderingIntent = kCGRenderingIntentDefault;
    vImage_Buffer buffer = {};
    if (vImageBuffer_InitWithCGImage(&buffer, &format, nullptr, image, kvImageNoFlags) != kvImageNoError) return false;
    rowBytes = buffer.rowBytes;
    const size_t tight = static_cast<size_t>(buffer.width) * channels * (bits / 8);
    out.resize(tight * buffer.height);
    for (size_t y = 0; y < buffer.height; y++) {
        memcpy(out.data() + y * tight, static_cast<const uint8_t*>(buffer.data) + y * buffer.rowBytes, tight);
    }
    free(buffer.data);
    return true;
}

}  // namespace

bool MetalRenderer::DecodeStoredImage(const std::string& path, int maxSide, StoredImage& out) {
    @autoreleasepool {
        out = StoredImage();
        out.failure = StoredImage::Failure::NotAPicture;
        NSString* nsPath = [NSString stringWithUTF8String:path.c_str()];
        if (!nsPath) return false;
        NSURL* url = [NSURL fileURLWithPath:nsPath];
        NSDictionary* noCache = @{(__bridge NSString*)kCGImageSourceShouldCache: @NO};
        CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, (__bridge CFDictionaryRef)noCache);
        if (!source) return false;
        // The header first: a picture past maxSide is refused before a pixel
        // is decoded.
        NSDictionary* props = CGImageSourceGetCount(source) > 0 ? CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, nullptr)) : nil;
        NSNumber* pw = props[(__bridge NSString*)kCGImagePropertyPixelWidth];
        NSNumber* ph = props[(__bridge NSString*)kCGImagePropertyPixelHeight];
        if (pw && ph && (pw.intValue > maxSide || ph.intValue > maxSide)) {
            CFRelease(source);
            out.width = pw.intValue;
            out.height = ph.intValue;
            NSNumber* turned = props[(__bridge NSString*)kCGImagePropertyOrientation];
            out.orientation = turned ? turned.intValue : 1;   // the words give the shown size
            out.failure = StoredImage::Failure::TooBig;
            return false;
        }
        CGImageRef image = props ? CGImageSourceCreateImageAtIndex(source, 0, (__bridge CFDictionaryRef)noCache) : nullptr;
        // A damaged file is the decoder's call: ImageIO reads one whose pixel
        // data stops or breaks, the rest left blank, and reports its status
        // complete all the same (checked 25 Nov).
        CFRelease(source);
        if (!image) return false;

        const size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
        CGColorSpaceRef space = CGImageGetColorSpace(image);
        CGColorSpaceModel model = space ? CGColorSpaceGetModel(space) : kCGColorSpaceModelUnknown;
        CGColorSpaceRef copySpace = space;
        if (model == kCGColorSpaceModelIndexed) {
            copySpace = CGColorSpaceGetBaseColorSpace(space);
            model = copySpace ? CGColorSpaceGetModel(copySpace) : kCGColorSpaceModelUnknown;
        }
        if (model != kCGColorSpaceModelRGB && model != kCGColorSpaceModelMonochrome) {
            out.failure = StoredImage::Failure::ColourModel;
            out.model = model == kCGColorSpaceModelCMYK ? "CMYK" : model == kCGColorSpaceModelLab ? "Lab" : "";
            CGImageRelease(image);
            return false;
        }
        if (CGImageGetBitmapInfo(image) & kCGBitmapFloatComponents) {
            out.failure = StoredImage::Failure::Float;
            CGImageRelease(image);
            return false;
        }

        const bool grey = model == kCGColorSpaceModelMonochrome;
        const int bits = CGImageGetBitsPerComponent(image) > 8 ? 16 : 8;
        std::vector<uint8_t> raw;
        size_t rowBytes = 0;
        const bool copied = CopyOut(image, copySpace, grey ? 2 : 4, bits, raw, rowBytes);

        // The profile only when the file carries one: an untagged file is
        // read as sRGB, as the Windows decode does (WIC reports no context).
        if (props[(__bridge NSString*)kCGImagePropertyProfileName] && space) {
            CFDataRef icc = CGColorSpaceCopyICCData(model == kCGColorSpaceModelRGB && copySpace ? copySpace : space);
            if (icc) {
                const uint8_t* bytes = CFDataGetBytePtr(icc);
                out.icc.assign(bytes, bytes + CFDataGetLength(icc));
                CFRelease(icc);
            }
        }
        CGImageRelease(image);
        if (!copied) {
            out.failure = StoredImage::Failure::Failed;
            return false;
        }
        NSNumber* orientation = props[(__bridge NSString*)kCGImagePropertyOrientation];
        out.orientation = orientation ? orientation.intValue : 1;

        const size_t pixels = w * h;
        if (bits == 8) {
            if (grey) {
                out.rgba8.resize(pixels * 4);
                for (size_t i = 0; i < pixels; i++) {
                    const uint8_t v = raw[i * 2], a = raw[i * 2 + 1];
                    out.rgba8[i * 4] = out.rgba8[i * 4 + 1] = out.rgba8[i * 4 + 2] = v;
                    out.rgba8[i * 4 + 3] = a;
                }
            } else {
                out.rgba8 = std::move(raw);
            }
        } else {
            const uint16_t* r16 = reinterpret_cast<const uint16_t*>(raw.data());
            out.rgba16.resize(pixels * 4);
            for (size_t i = 0; i < pixels; i++) {
                if (grey) {
                    out.rgba16[i * 4] = out.rgba16[i * 4 + 1] = out.rgba16[i * 4 + 2] = r16[i * 2];
                    out.rgba16[i * 4 + 3] = r16[i * 2 + 1];
                } else {
                    for (int k = 0; k < 4; k++) out.rgba16[i * 4 + k] = r16[i * 4 + k];
                }
            }
        }
        out.width = static_cast<int>(w);
        out.height = static_cast<int>(h);
        out.failure = StoredImage::Failure::None;
        return true;
    }
}

}  // namespace magerie
