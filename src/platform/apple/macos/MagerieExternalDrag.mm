#import "platform/apple/macos/MagerieExternalDrag.h"

#include <algorithm>
#include <cmath>

namespace {

NSDictionary* FileURLsOnly() { return @{NSPasteboardURLReadingFileURLsOnlyKey: @YES}; }

// `point` (the view's own, bottom-left origin) in top-left points.
NSPoint TopLeft(NSView* view, NSPoint point) {
    return view.isFlipped ? point : NSMakePoint(point.x, view.bounds.size.height - point.y);
}

std::string OperationName(NSDragOperation op) {
    if (op & NSDragOperationCopy) return "copy";
    if (op & NSDragOperationLink) return "link";
    if (op & NSDragOperationMove) return "move";
    if (op & NSDragOperationGeneric) return "generic";
    return "none";
}

// `draw` into a straight-alpha RGBA image `size` points big at `scale`.
bool Render(NSSize size, CGFloat scale, void (^draw)(void), magerie::ExternalDragImage* out) {
    const int w = static_cast<int>(std::ceil(size.width * scale)), h = static_cast<int>(std::ceil(size.height * scale));
    if (w <= 0 || h <= 0 || w > 2048 || h > 2048) return false;
    out->rgba.assign(static_cast<size_t>(w) * h * 4, 0);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(out->rgba.data(), w, h, 8, static_cast<size_t>(w) * 4, space,
                                             kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(space);
    if (!ctx) return false;
    CGContextScaleCTM(ctx, scale, scale);
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithCGContext:ctx flipped:NO]];
    draw();
    [NSGraphicsContext restoreGraphicsState];
    CGContextRelease(ctx);
    // Drawn premultiplied; stored straight.
    for (size_t i = 0; i + 3 < out->rgba.size(); i += 4) {
        const unsigned a = out->rgba[i + 3];
        if (a == 0 || a == 255) continue;
        for (size_t c = 0; c < 3; c++) out->rgba[i + c] = static_cast<uint8_t>(std::min(255u, (out->rgba[i + c] * 255 + a / 2) / a));
    }
    out->width = w;
    out->height = h;
    return true;
}

// An item's image where the OS draws it: its own image components when the
// drag has them, else its file's icon over its frame.
void DrawItem(NSDraggingItem* item, NSRect frame) {
    BOOL drew = NO;
    for (NSDraggingImageComponent* component in item.imageComponents) {
        NSImage* image = nil;
        if ([component.contents isKindOfClass:[NSImage class]]) {
            image = component.contents;
        } else if (component.contents && CFGetTypeID((__bridge CFTypeRef)component.contents) == CGImageGetTypeID()) {
            image = [[NSImage alloc] initWithCGImage:(__bridge CGImageRef)component.contents size:component.frame.size];
        }
        if (!image) continue;
        [image drawInRect:component.frame fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1.0];
        drew = YES;
    }
    if (drew) return;
    NSURL* url = [item.item isKindOfClass:[NSURL class]] ? item.item : nil;
    if (!url.fileURL) return;
    NSImage* icon = [[NSWorkspace sharedWorkspace] iconForFile:url.path];
    [icon drawInRect:NSMakeRect(0, 0, frame.size.width, frame.size.height) fromRect:NSZeroRect
           operation:NSCompositingOperationSourceOver fraction:1.0];
}

}  // namespace

NSDragOperation MagerieDragOperation(id<NSDraggingInfo> info) {
    return [[info draggingPasteboard] canReadObjectForClasses:@[[NSURL class]] options:FileURLsOnly()] ? NSDragOperationCopy
                                                                                                        : NSDragOperationNone;
}

magerie::ExternalDrag MagerieExternalDragFrom(id<NSDraggingInfo> info, NSView* view, magerie::ExternalDrag::Phase phase,
                                              NSDragOperation op) {
    magerie::ExternalDrag drag;
    drag.phase = phase;
    const NSPoint at = TopLeft(view, [view convertPoint:[info draggingLocation] fromView:nil]);
    drag.x = static_cast<float>(at.x);
    drag.y = static_cast<float>(at.y);
    drag.op = OperationName(op);
    drag.count = static_cast<int>(std::max<NSInteger>(0, info.numberOfValidItemsForDrop));
    if (phase != magerie::ExternalDrag::Phase::Enter || op == NSDragOperationNone) return drag;
    const CGFloat scale = view.window ? view.window.backingScaleFactor : 2;
    std::vector<magerie::ExternalDragImage>* images = &drag.images;
    [info enumerateDraggingItemsWithOptions:0
                                    forView:view
                                    classes:@[[NSURL class]]
                              searchOptions:FileURLsOnly()
                                 usingBlock:^(NSDraggingItem* item, NSInteger, BOOL* stop) {
                                     if (images->size() >= static_cast<size_t>(magerie::ExternalDrag::kMaxImages)) {
                                         *stop = YES;
                                         return;
                                     }
                                     NSRect frame = item.draggingFrame;
                                     if (frame.size.width <= 0 || frame.size.height <= 0) {
                                         // No frame from the source: the icon centred on the pointer, as Finder's.
                                         const NSPoint p = [view convertPoint:[info draggingLocation] fromView:nil];
                                         frame = NSMakeRect(p.x - 32, p.y - 32, 64, 64);
                                     }
                                     magerie::ExternalDragImage image;
                                     if (!Render(frame.size, scale, ^{ DrawItem(item, frame); }, &image)) return;
                                     const NSPoint topLeft = TopLeft(view, NSMakePoint(frame.origin.x, view.isFlipped ? frame.origin.y
                                                                                                                    : NSMaxY(frame)));
                                     image.x = static_cast<float>(topLeft.x) - drag.x;
                                     image.y = static_cast<float>(topLeft.y) - drag.y;
                                     image.w = static_cast<float>(frame.size.width);
                                     image.h = static_cast<float>(frame.size.height);
                                     images->push_back(std::move(image));
                                 }];
    return drag;
}

bool MagerieDroppedFiles(id<NSDraggingInfo> info, NSView* view, std::vector<std::string>* files, float* x, float* y) {
    NSArray<NSURL*>* urls = [[info draggingPasteboard] readObjectsForClasses:@[[NSURL class]] options:FileURLsOnly()];
    for (NSURL* url in urls) {
        if (url.fileURL) files->push_back(url.path.UTF8String);
    }
    if (files->empty()) return false;
    const NSPoint at = TopLeft(view, [view convertPoint:[info draggingLocation] fromView:nil]);
    *x = static_cast<float>(at.x);
    *y = static_cast<float>(at.y);
    return true;
}

bool MagerieDragCountImage(int count, float scale, magerie::CursorImage* out) {
    if (count < 2 || scale <= 0) return false;
    NSString* text = [NSString stringWithFormat:@"%d", count];
    NSDictionary* attrs = @{
        NSFontAttributeName: [NSFont boldSystemFontOfSize:12],
        NSForegroundColorAttributeName: [NSColor whiteColor],
    };
    const NSSize textSize = [text sizeWithAttributes:attrs];
    const CGFloat h = 20, w = std::max<CGFloat>(h, std::ceil(textSize.width) + 12);
    magerie::ExternalDragImage image;
    const bool ok = Render(NSMakeSize(w, h), scale, ^{
        NSBezierPath* pill = [NSBezierPath bezierPathWithRoundedRect:NSMakeRect(0.5, 0.5, w - 1, h - 1) xRadius:(h - 1) / 2 yRadius:(h - 1) / 2];
        [[NSColor systemRedColor] setFill];
        [pill fill];
        [[NSColor whiteColor] setStroke];
        pill.lineWidth = 1;
        [pill stroke];
        [text drawAtPoint:NSMakePoint((w - textSize.width) / 2, (h - textSize.height) / 2) withAttributes:attrs];
    }, &image);
    if (!ok) return false;
    out->rgba = std::move(image.rgba);
    out->premultiplied = false;
    out->width = image.width;
    out->height = image.height;
    out->hotX = static_cast<float>(image.width) / 2;
    out->hotY = static_cast<float>(image.height) / 2;
    out->scale = scale;
    return true;
}

// A drag a Finder drag of files would be, for the tests: the files on a
// pasteboard of its own (never the person's), the window's own location, and
// each item 64 points square under the pointer, the next a little lower right.
@interface MagerieTestDraggingInfo : NSObject <NSDraggingInfo>
@property (nonatomic, strong) NSPasteboard* pasteboard;
@property (nonatomic, strong) NSArray<NSURL*>* urls;
@property (nonatomic, weak) NSView* view;
@property (nonatomic) NSPoint windowLocation;
@property (nonatomic) NSInteger sequence;
@end

@implementation MagerieTestDraggingInfo
@synthesize draggingFormation;
@synthesize animatesToDestination;
@synthesize numberOfValidItemsForDrop;
@synthesize springLoadingHighlight;

- (NSWindow*)draggingDestinationWindow { return self.view.window; }
- (NSDragOperation)draggingSourceOperationMask { return NSDragOperationEvery; }
- (NSPoint)draggingLocation { return self.windowLocation; }
- (NSPoint)draggedImageLocation { return self.windowLocation; }
- (NSImage*)draggedImage { return nil; }
- (NSPasteboard*)draggingPasteboard { return self.pasteboard; }
- (id)draggingSource { return nil; }
- (NSInteger)draggingSequenceNumber { return self.sequence; }
- (void)slideDraggedImageTo:(NSPoint)screenPoint {}
- (NSArray<NSString*>*)namesOfPromisedFilesDroppedAtDestination:(NSURL*)dropDestination { return nil; }
- (void)resetSpringLoading {}
- (void)enumerateDraggingItemsWithOptions:(NSDraggingItemEnumerationOptions)enumOpts
                                  forView:(NSView*)view
                                  classes:(NSArray<Class>*)classArray
                            searchOptions:(NSDictionary<NSPasteboardReadingOptionKey, id>*)searchOptions
                               usingBlock:(void (^)(NSDraggingItem* draggingItem, NSInteger idx, BOOL* stop))block {
    const NSPoint p = [view convertPoint:self.windowLocation fromView:nil];
    BOOL stop = NO;
    for (NSInteger i = 0; i < static_cast<NSInteger>(self.urls.count) && !stop; i++) {
        NSDraggingItem* item = [[NSDraggingItem alloc] initWithPasteboardWriter:self.urls[i]];
        const CGFloat step = 6 * i;
        item.draggingFrame = NSMakeRect(p.x - 32 + step, p.y - 32 - (view.isFlipped ? -step : step), 64, 64);
        block(item, i, &stop);
    }
}
@end

static MagerieTestDraggingInfo* gTestDrag = nil;

bool MagerieInjectExternalDrag(NSView<NSDraggingDestination>* destination, const std::string& phase, float x, float y,
                               const std::vector<std::string>& files) {
    if (!destination) return false;
    if (phase == "enter") {
        static NSInteger sequence = 0;
        MagerieTestDraggingInfo* info = [[MagerieTestDraggingInfo alloc] init];
        NSMutableArray<NSURL*>* urls = [NSMutableArray array];
        for (const auto& f : files) [urls addObject:[NSURL fileURLWithPath:[NSString stringWithUTF8String:f.c_str()]]];
        info.urls = urls;
        info.pasteboard = [NSPasteboard pasteboardWithUniqueName];
        [info.pasteboard clearContents];
        [info.pasteboard writeObjects:urls];
        info.view = destination;
        info.sequence = ++sequence;
        info.numberOfValidItemsForDrop = static_cast<NSInteger>(urls.count);
        if (gTestDrag) [gTestDrag.pasteboard releaseGlobally];
        gTestDrag = info;
    } else if (!gTestDrag || (phase != "move" && phase != "exit" && phase != "drop")) {
        return false;
    }
    MagerieTestDraggingInfo* info = gTestDrag;
    const NSPoint inView = destination.isFlipped ? NSMakePoint(x, y) : NSMakePoint(x, destination.bounds.size.height - y);
    info.windowLocation = [destination convertPoint:inView toView:nil];
    if (phase == "enter") {
        [destination draggingEntered:info];
        return true;
    }
    if (phase == "move") {
        if ([destination respondsToSelector:@selector(draggingUpdated:)]) [destination draggingUpdated:info];
        return true;
    }
    if (phase == "exit") {
        if ([destination respondsToSelector:@selector(draggingExited:)]) [destination draggingExited:info];
    } else {
        BOOL ok = ![destination respondsToSelector:@selector(prepareForDragOperation:)] || [destination prepareForDragOperation:info];
        if (ok) ok = [destination performDragOperation:info];
        if (ok && [destination respondsToSelector:@selector(concludeDragOperation:)]) [destination concludeDragOperation:info];
    }
    if ([destination respondsToSelector:@selector(draggingEnded:)]) [destination draggingEnded:info];
    [info.pasteboard releaseGlobally];
    gTestDrag = nil;
    return true;
}
