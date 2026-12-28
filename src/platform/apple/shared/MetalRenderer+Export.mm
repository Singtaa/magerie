// Image export (PNG, JPEG, TIFF, WebP, EXR), split out of MetalRenderer.mm
// (the #190 shape) when it gained the float-precise straight-alpha path. Its
// D2D twin is D2DRenderer::ExportTextureToFile in D2DRenderer.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import <Metal/Metal.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>
#include "renderer/StraightAlpha.h"
#include <string>
#include <vector>
#include <webp/encode.h>

namespace magerie {

bool MetalRenderer::ExportTextureToFile(void* texture, int width, int height,
                                        const std::string& path, const std::string& format,
                                        int quality, bool straightSource) {
    @autoreleasepool {
        if (!texture || width <= 0 || height <= 0 || path.empty()) return false;

        NSUInteger bytesPerRow = (NSUInteger)width * 4;
        NSUInteger dataSize = (NSUInteger)height * bytesPerRow;

        // A float texture (an Alpha Merge's height-in-alpha pack, a 16F chain)
        // going to a format that keeps alpha: read it back in float and divide
        // by alpha there (StraightAlpha.h), so low alpha keeps its colour. A
        // straight source (the Image Exporter's Alpha pack) is only quantized,
        // in float or as its bytes. `straight` then holds the file's pixels;
        // everything else reads the 8-bit premultiplied bytes into
        // `pixelData`, as before.
        const MTLPixelFormat pf = ((__bridge id<MTLTexture>)texture).pixelFormat;
        const bool floatSource = pf == MTLPixelFormatRGBA16Float || pf == MTLPixelFormatRGBA32Float;
        const bool keepsAlpha = format == "png" || format == "tiff" || format == "webp";

        // EXR of a float texture keeps its floats (#1250): a 32-bit float
        // CGImage of straight RGBA, alpha divided in float. Before, every
        // texture went to 8-bit bytes first, so a 32F chain's EXR held 256
        // levels. An 8-bit texture keeps the path below.
        if (floatSource && format == "exr") {
            const size_t pixels = (size_t)width * (size_t)height;
            std::vector<float> floats(pixels * 4);
            if (!ReadTextureDataFloat(texture, width, height, floats.data())) {
                NSLog(@"ExportTextureToFile: Failed to read float texture data");
                return false;
            }
            if (!straightSource) StraightInPlaceFloat(floats.data(), pixels);
            CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
            CGDataProviderRef provider = CGDataProviderCreateWithData(
                nullptr, floats.data(), floats.size() * sizeof(float), nullptr);
            CGImageRef image = provider ? CGImageCreate((size_t)width, (size_t)height, 32, 128,
                (size_t)width * 16, space,
                kCGBitmapByteOrder32Host | kCGBitmapFloatComponents | kCGImageAlphaLast,
                provider, nullptr, false, kCGRenderingIntentDefault) : nullptr;
            if (provider) CGDataProviderRelease(provider);
            CGColorSpaceRelease(space);
            if (!image) {
                NSLog(@"ExportTextureToFile: Failed to create float CGImage");
                return false;
            }
            NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path.c_str()]];
            CGImageDestinationRef destination = CGImageDestinationCreateWithURL(
                (__bridge CFURLRef)url, CFSTR("com.ilm.openexr-image"), 1, NULL);
            if (!destination) {
                CGImageRelease(image);
                NSLog(@"ExportTextureToFile: ImageIO rejected EXR on this macOS");
                return false;
            }
            CGImageDestinationAddImage(destination, image, NULL);
            const bool written = CGImageDestinationFinalize(destination);
            CFRelease(destination);
            CGImageRelease(image);
            if (!written) NSLog(@"ExportTextureToFile: EXR write failed at '%s'", path.c_str());
            return written;
        }
        std::vector<uint8_t> straight;
        std::vector<uint8_t> pixelData;
        if (floatSource && (keepsAlpha || straightSource)) {
            std::vector<float> floats((size_t)width * (size_t)height * 4);
            if (!ReadTextureDataFloat(texture, width, height, floats.data())) {
                NSLog(@"ExportTextureToFile: Failed to read float texture data");
                return false;
            }
            straight.resize(dataSize);
            if (straightSource) {
                Straight8FromStraightFloat(floats.data(), (size_t)width * (size_t)height, straight.data());
            } else {
                StraightFromPremultipliedFloat(floats.data(), (size_t)width * (size_t)height, straight.data());
            }
        } else {
            pixelData.resize(dataSize);
            if (!ReadTextureData(texture, width, height, pixelData.data())) {
                NSLog(@"ExportTextureToFile: Failed to read texture data");
                return false;
            }
            if (straightSource) straight.swap(pixelData);
        }

        // WebP: macOS ImageIO can read WebP but not write it (verified via
        // CGImageDestinationCopyTypeIdentifiers on macOS 15). Use libwebp
        // directly. Lossless when quality == 100, lossy otherwise.
        //
        // Magerie's textures use premultiplied alpha throughout the pipeline
        // (see MetalRenderer.mm:1341 and friends), but libwebp's RGBA APIs
        // expect straight (non-premultiplied) alpha: feeding premultiplied
        // bytes darkens RGB in semi-transparent regions ("black halo"). So
        // we unpremultiply into a scratch buffer just for WebP encoding.
        if (format == "webp") {
            const bool divide = straight.empty();
            if (divide) straight.resize(dataSize);
            for (size_t i = 0; divide && i + 3 < dataSize; i += 4) {
                uint8_t a = pixelData[i + 3];
                if (a == 0) {
                    straight[i] = 0;
                    straight[i + 1] = 0;
                    straight[i + 2] = 0;
                    straight[i + 3] = 0;
                } else if (a == 255) {
                    straight[i] = pixelData[i];
                    straight[i + 1] = pixelData[i + 1];
                    straight[i + 2] = pixelData[i + 2];
                    straight[i + 3] = 255;
                } else {
                    // RGB / (A/255) with rounding, clamped to 255
                    int r = (pixelData[i]     * 255 + (a / 2)) / a;
                    int g = (pixelData[i + 1] * 255 + (a / 2)) / a;
                    int b = (pixelData[i + 2] * 255 + (a / 2)) / a;
                    straight[i]     = r > 255 ? 255 : (uint8_t)r;
                    straight[i + 1] = g > 255 ? 255 : (uint8_t)g;
                    straight[i + 2] = b > 255 ? 255 : (uint8_t)b;
                    straight[i + 3] = a;
                }
            }

            uint8_t* webpOut = nullptr;
            size_t webpSize = 0;
            if (quality >= 100) {
                webpSize = WebPEncodeLosslessRGBA(
                    straight.data(), width, height, (int)bytesPerRow, &webpOut);
            } else {
                webpSize = WebPEncodeRGBA(
                    straight.data(), width, height, (int)bytesPerRow,
                    (float)quality, &webpOut);
            }
            if (webpSize == 0 || !webpOut) {
                NSLog(@"ExportTextureToFile: libwebp encode failed");
                if (webpOut) WebPFree(webpOut);
                return false;
            }
            NSString* nsPath = [NSString stringWithUTF8String:path.c_str()];
            NSData* data = [NSData dataWithBytesNoCopy:webpOut length:webpSize freeWhenDone:NO];
            BOOL writeOk = [data writeToFile:nsPath atomically:YES];
            WebPFree(webpOut);
            if (!writeOk) {
                NSLog(@"ExportTextureToFile: failed to write WebP file at '%s'", path.c_str());
            }
            return writeOk;
        }

        // Create CGImage from RGBA pixel data: straight (kCGImageAlphaLast,
        // which ImageIO writes as it is) or premultiplied (ImageIO divides).
        CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
        CGImageRef image = nullptr;
        if (!straight.empty()) {
            CGDataProviderRef provider = CGDataProviderCreateWithData(nullptr, straight.data(), dataSize, nullptr);
            if (provider) {
                image = CGImageCreate((size_t)width, (size_t)height, 8, 32, bytesPerRow, colorSpace,
                    kCGBitmapByteOrderDefault | kCGImageAlphaLast, provider, nullptr, false,
                    kCGRenderingIntentDefault);
                CGDataProviderRelease(provider);
            }
        } else {
            CGContextRef context = CGBitmapContextCreate(
                pixelData.data(), (size_t)width, (size_t)height, 8, bytesPerRow,
                colorSpace, kCGImageAlphaPremultipliedLast);
            if (!context) {
                CGColorSpaceRelease(colorSpace);
                NSLog(@"ExportTextureToFile: Failed to create bitmap context");
                return false;
            }
            image = CGBitmapContextCreateImage(context);
            CGContextRelease(context);
        }
        CGColorSpaceRelease(colorSpace);

        if (!image) {
            NSLog(@"ExportTextureToFile: Failed to create CGImage");
            return false;
        }

        // ImageIO path for PNG, JPEG, TIFF, EXR. WebP is handled above via
        // libwebp because macOS ImageIO only reads WebP, never writes it.
        CFStringRef imageType = nullptr;
        bool isLossy = false;
        if (format == "png") {
            imageType = CFSTR("public.png");
        } else if (format == "jpeg" || format == "jpg") {
            imageType = CFSTR("public.jpeg");
            isLossy = true;
        } else if (format == "tiff") {
            imageType = CFSTR("public.tiff");
        } else if (format == "exr") {
            imageType = CFSTR("com.ilm.openexr-image");
        } else {
            CGImageRelease(image);
            NSLog(@"ExportTextureToFile: Unsupported format '%s'", format.c_str());
            return false;
        }

        // Write to file
        NSString* nsPath = [NSString stringWithUTF8String:path.c_str()];
        NSURL* url = [NSURL fileURLWithPath:nsPath];

        CGImageDestinationRef destination = CGImageDestinationCreateWithURL(
            (__bridge CFURLRef)url, imageType, 1, NULL);
        if (!destination) {
            CGImageRelease(image);
            NSLog(@"ExportTextureToFile: ImageIO rejected format '%s' on this macOS, UTI '%@'",
                  format.c_str(), (__bridge NSString*)imageType);
            return false;
        }

        // Compression quality applies to JPEG and WebP (both lossy).
        // PNG/TIFF/EXR are lossless: no quality property.
        if (isLossy) {
            NSDictionary* props = @{
                (__bridge NSString*)kCGImageDestinationLossyCompressionQuality:
                    @(quality / 100.0)
            };
            CGImageDestinationAddImage(destination, image, (__bridge CFDictionaryRef)props);
        } else {
            CGImageDestinationAddImage(destination, image, NULL);
        }

        bool success = CGImageDestinationFinalize(destination);

        CFRelease(destination);
        CGImageRelease(image);

        if (!success) {
            NSLog(@"ExportTextureToFile: CGImageDestinationFinalize failed for format '%s' at path '%s'",
                  format.c_str(), path.c_str());
        }

        return success;
    }
}

// TEST ONLY (#1250): a picture file's pixels as ImageIO decodes them, drawn
// into a 32-bit float straight-RGBA bitmap in the file's own colour space.
bool MetalRenderer::ReadFloatImageForTests(const std::string& path, int& width, int& height,
                                           std::vector<float>& rgba) {
    @autoreleasepool {
        NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path.c_str()]];
        CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, nullptr);
        if (!source) return false;
        CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, nullptr);
        CFRelease(source);
        if (!image) return false;
        width = (int)CGImageGetWidth(image);
        height = (int)CGImageGetHeight(image);
        rgba.assign((size_t)width * (size_t)height * 4, 0.0f);
        CGColorSpaceRef space = CGImageGetColorSpace(image);
        CGContextRef ctx = CGBitmapContextCreate(rgba.data(), (size_t)width, (size_t)height, 32,
            (size_t)width * 16, space,
            kCGBitmapByteOrder32Host | kCGBitmapFloatComponents | kCGImageAlphaPremultipliedLast);
        if (!ctx) { CGImageRelease(image); return false; }
        CGContextSetBlendMode(ctx, kCGBlendModeCopy);
        CGContextDrawImage(ctx, CGRectMake(0, 0, width, height), image);
        CGContextRelease(ctx);
        CGImageRelease(image);
        StraightInPlaceFloat(rgba.data(), (size_t)width * (size_t)height);
        return true;
    }
}

}  // namespace magerie
