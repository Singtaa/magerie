// An image file's size from its header (#1084: a drop sizes its node with no
// decode), split out of MetalRenderer.mm (the #190 shape). Its D2D twin is
// platform/windows/D2DRenderer+ImageProbe.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import <AppKit/AppKit.h>

namespace magerie {

bool MetalRenderer::ProbeImageSize(const std::string& path, int& width, int& height) {
    @autoreleasepool {
        width = height = 0;
        // The decoders' own size rule (the first bitmap rep's pixels, else
        // the image's size), without the draw that decodes the pixels: an
        // NSImage reads its reps' headers and decodes on first draw.
        NSString* nsPath = [NSString stringWithUTF8String:path.c_str()];
        if (!nsPath) return false;
        NSImage* image = [[NSImage alloc] initWithContentsOfFile:nsPath];
        if (!image) return false;
        NSSize imageSize = [image size];
        for (NSImageRep* rep in [image representations]) {
            if ([rep isKindOfClass:[NSBitmapImageRep class]]) {
                imageSize = NSMakeSize([rep pixelsWide], [rep pixelsHigh]);
                break;
            }
        }
        if (imageSize.width <= 0 || imageSize.height <= 0) return false;
        width = (int)imageSize.width;
        height = (int)imageSize.height;
        return true;
    }
}

} // namespace magerie
