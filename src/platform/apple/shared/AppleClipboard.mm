// macOS IClipboard (core/clipboard/Clipboard.h) over NSPasteboard.
#import "platform/apple/shared/AppleClipboard.h"
#import "clipboard/ImageSourceURL.h"
#import <AppKit/AppKit.h>
#include "runtime/TestConfig.h"

#include <cstdlib>

namespace magerie {

// The general pasteboard, or under --dev-ui with MAGERIE_PASTEBOARD set, the
// pasteboard of that name: an agent driving a dev app (a Record Mode take,
// docs/design/record-mode.md) pastes by keyboard without touching the
// clipboard of the person at the Mac. A release build has no dev UI.
static NSPasteboard* Pasteboard() {
    static NSPasteboard* board = [] {
        const char* name = std::getenv("MAGERIE_PASTEBOARD");
        if (g_testConfig.devUI && name && *name) {
            return [NSPasteboard pasteboardWithName:[NSString stringWithUTF8String:name]];
        }
        return [NSPasteboard generalPasteboard];
    }();
    return board;
}

void AppleClipboard::SetText(const std::string& text) {
    NSPasteboard* pasteboard = Pasteboard();
    [pasteboard clearContents];
    NSString* nsText = [NSString stringWithUTF8String:text.c_str()];
    if (nsText) {
        [pasteboard setString:nsText forType:NSPasteboardTypeString];
    }
}

std::string AppleClipboard::GetText() {
    NSPasteboard* pasteboard = Pasteboard();
    NSString* text = [pasteboard stringForType:NSPasteboardTypeString];
    if (text) {
        const char* utf8 = [text UTF8String];
        if (utf8) return std::string(utf8);
    }
    return "";
}

bool AppleClipboard::HasImage() {
    NSPasteboard* pasteboard = Pasteboard();
    return [pasteboard canReadObjectForClasses:@[[NSImage class]] options:nil];
}

bool AppleClipboard::GetImageAsFile(const std::string& destPath) {
    NSPasteboard* pasteboard = Pasteboard();
    NSString* nsPath = [NSString stringWithUTF8String:destPath.c_str()];
    if (!nsPath) return false;

    // Raw flavors FIRST: an animated GIF / APNG / WebP keeps its frames
    // only if we take the pasteboard bytes verbatim - the NSImage fallback
    // below flattens to the first frame via TIFF. The extension of destPath
    // is advisory; consumers sniff magic bytes.
    for (NSString* type in @[ @"com.compuserve.gif", @"public.png", @"org.webmproject.webp" ]) {
        NSData* raw = [pasteboard dataForType:type];
        if (raw && raw.length > 0) {
            fprintf(stderr, "[Clipboard] image via raw flavor %s (%lu bytes)\n", type.UTF8String, (unsigned long)raw.length);
            return [raw writeToFile:nsPath atomically:YES];
        }
    }
    fprintf(stderr, "[Clipboard] no raw image flavor; falling back to NSImage flatten. types: %s\n",
            [[pasteboard.types componentsJoinedByString:@", "] UTF8String] ?: "(none)");

    NSArray<NSImage*>* images = [pasteboard readObjectsForClasses:@[[NSImage class]] options:nil];
    if (!images || images.count == 0) return false;

    NSData* tiffData = [images[0] TIFFRepresentation];
    if (!tiffData) return false;

    NSBitmapImageRep* rep = [NSBitmapImageRep imageRepWithData:tiffData];
    if (!rep) return false;

    NSData* pngData = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    if (!pngData) return false;

    return [pngData writeToFile:nsPath atomically:YES];
}

std::string AppleClipboard::GetImageSourceURL() {
    NSPasteboard* pasteboard = Pasteboard();
    // Base: Chromium's source-url, else public.url.
    auto utf8 = [](NSString* s) { return std::string(s && s.UTF8String ? s.UTF8String : ""); };
    std::string base = utf8([pasteboard stringForType:@"org.chromium.source-url"]);
    if (base.empty()) base = utf8([pasteboard stringForType:@"public.url"]);
    const std::string url = clipboard::ImageSourceURL(utf8([pasteboard stringForType:@"public.html"]), base);
    if (url.empty()) {
        fprintf(stderr, "[Clipboard] no image source url. types: %s\n",
                [[pasteboard.types componentsJoinedByString:@", "] UTF8String] ?: "(none)");
    } else {
        fprintf(stderr, "[Clipboard] image source url: %s\n", url.c_str());
    }
    return url;
}

bool AppleClipboard::SetImageFromFile(const std::string& srcPath) {
    NSString* nsPath = [NSString stringWithUTF8String:srcPath.c_str()];
    if (!nsPath) return false;

    NSData* fileData = [NSData dataWithContentsOfFile:nsPath];
    if (!fileData) return false;

    NSImage* image = [[NSImage alloc] initWithData:fileData];
    if (!image) return false;

    NSBitmapImageRep* rep = nil;
    for (NSImageRep* r in image.representations) {
        if ([r isKindOfClass:[NSBitmapImageRep class]]) {
            rep = (NSBitmapImageRep*)r;
            break;
        }
    }
    NSData* tiffData = rep ? [rep TIFFRepresentation] : [image TIFFRepresentation];
    if (!tiffData) return false;

    NSBitmapImageRep* bitmap = rep ?: [NSBitmapImageRep imageRepWithData:tiffData];
    NSData* pngData = bitmap ? [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}] : nil;

    NSPasteboard* pasteboard = Pasteboard();
    [pasteboard clearContents];

    // Declare both PNG and TIFF so PNG-only and TIFF-only consumers both succeed.
    NSMutableArray* types = [NSMutableArray array];
    if (pngData) [types addObject:NSPasteboardTypePNG];
    [types addObject:NSPasteboardTypeTIFF];
    [pasteboard declareTypes:types owner:nil];

    bool ok = true;
    if (pngData) {
        ok = [pasteboard setData:pngData forType:NSPasteboardTypePNG] && ok;
    }
    ok = [pasteboard setData:tiffData forType:NSPasteboardTypeTIFF] && ok;
    return ok;
}

bool AppleClipboard::SetImagePNG(const std::string& png) {
    if (png.empty()) return false;
    NSData* pngData = [NSData dataWithBytes:png.data() length:png.size()];
    NSBitmapImageRep* bitmap = [NSBitmapImageRep imageRepWithData:pngData];
    if (!bitmap) return false;
    NSData* tiffData = [bitmap TIFFRepresentation];
    NSPasteboard* pasteboard = Pasteboard();
    [pasteboard clearContents];
    // PNG and TIFF, as SetImageFromFile: PNG-only and TIFF-only readers both take it.
    NSMutableArray* types = [NSMutableArray arrayWithObject:NSPasteboardTypePNG];
    if (tiffData) [types addObject:NSPasteboardTypeTIFF];
    [pasteboard declareTypes:types owner:nil];
    bool ok = [pasteboard setData:pngData forType:NSPasteboardTypePNG];
    if (tiffData) ok = [pasteboard setData:tiffData forType:NSPasteboardTypeTIFF] && ok;
    return ok;
}

int AppleClipboard::GetChangeCount() {
    return static_cast<int>(Pasteboard().changeCount);
}

void AppleClipboard::SetFlavors(const std::string& text, const ClipboardFlavors& flavors) {
    NSPasteboard* pasteboard = Pasteboard();
    // One clear, then every flavour on the same item: one change.
    [pasteboard clearContents];
    auto put = [&](const std::string& s, NSPasteboardType type) {
        if (s.empty()) return;
        NSString* ns = [[NSString alloc] initWithBytes:s.data() length:s.size() encoding:NSUTF8StringEncoding];
        if (ns) [pasteboard setString:ns forType:type];
    };
    put(text, NSPasteboardTypeString);
    put(flavors.html, NSPasteboardTypeHTML);
    put(flavors.tsv, NSPasteboardTypeTabularText);
}

ClipboardFlavors AppleClipboard::GetFlavors(size_t maxBytes) {
    ClipboardFlavors out;
    NSPasteboard* pasteboard = Pasteboard();
    NSArray<NSPasteboardType>* types = pasteboard.types;
    for (NSPasteboardType t in types) {
        if (t.UTF8String) out.types.emplace_back(t.UTF8String);
    }
    auto capped = [&](NSPasteboardType type) {
        if (![types containsObject:type]) return std::string();
        NSString* s = [pasteboard stringForType:type];
        const char* utf8 = s.UTF8String;
        if (!utf8) return std::string();
        const size_t len = strlen(utf8);
        if (len > maxBytes) {
            out.truncated = true;
            return std::string();
        }
        return std::string(utf8, len);
    };
    out.html = capped(NSPasteboardTypeHTML);
    out.tsv = capped(NSPasteboardTypeTabularText);
    // Web URLs only: file URLs are GetFilePaths' (a Finder copy carries both).
    NSArray<NSURL*>* urls = [pasteboard readObjectsForClasses:@[[NSURL class]] options:nil];
    for (NSURL* url in urls) {
        if (url.isFileURL || !url.absoluteString.UTF8String) continue;
        out.urls.emplace_back(url.absoluteString.UTF8String);
    }
    return out;
}

std::vector<std::string> AppleClipboard::GetFilePaths() {
    std::vector<std::string> result;
    NSPasteboard* pasteboard = Pasteboard();
    NSArray<NSURL*>* urls = [pasteboard readObjectsForClasses:@[[NSURL class]]
                                                      options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
    if (!urls) return result;

    for (NSURL* url in urls) {
        if (url.filePathURL) {
            const char* path = [url.filePathURL.path UTF8String];
            if (path) {
                result.emplace_back(path);
            }
        }
    }
    return result;
}

} // namespace magerie
