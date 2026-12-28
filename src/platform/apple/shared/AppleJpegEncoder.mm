// EncodeRGBAToJpeg through AppKit (renderer/PngEncoder.h). PNG is encoded
// in core, the same bytes on every platform (src/core/renderer/PngEncoder.cpp).

#import <AppKit/AppKit.h>

#include "renderer/PngEncoder.h"

namespace magerie {

std::vector<uint8_t> EncodeRGBAToJpeg(const uint8_t* rgba, int width, int height, int quality) {
    if (!rgba || width <= 0 || height <= 0) return {};
    if (quality < 1) quality = 1;
    if (quality > 100) quality = 100;

    @autoreleasepool {
        NSBitmapImageRep* rep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL
            pixelsWide:width
            pixelsHigh:height
            bitsPerSample:8
            samplesPerPixel:4
            hasAlpha:YES
            isPlanar:NO
            colorSpaceName:NSDeviceRGBColorSpace
            bytesPerRow:width * 4
            bitsPerPixel:32];
        if (!rep) return {};

        unsigned char* dest = [rep bitmapData];
        if (!dest) return {};
        memcpy(dest, rgba, (size_t)width * (size_t)height * 4);

        // JPEG carries no alpha; AppKit flattens it. NSImageCompressionFactor
        // is 0..1 (1 = best).
        NSData* jpegData = [rep representationUsingType:NSBitmapImageFileTypeJPEG
                                            properties:@{ NSImageCompressionFactor: @(quality / 100.0) }];
        if (!jpegData) return {};

        const uint8_t* bytes = (const uint8_t*)[jpegData bytes];
        NSUInteger length = [jpegData length];
        return std::vector<uint8_t>(bytes, bytes + length);
    }
}

} // namespace magerie
