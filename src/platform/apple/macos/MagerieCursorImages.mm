#import "platform/apple/macos/MagerieCursorImages.h"
#import "platform/apple/macos/MagerieExternalDrag.h"

#include <cmath>
#include <cstdlib>

// Build a 4-way arrow cursor (the "move" cursor). NSCursor has no built-in
// equivalent on macOS — its `openHandCursor` is the closest system glyph, but
// for a cross-platform "drag to move" affordance that matches Windows' SIZEALL
// we draw a simple glyph ourselves. Cached via dispatch_once.
NSCursor* MagerieMoveCursor(void) {
    static NSCursor* sCursor = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        const CGFloat S = 24.0;
        NSImage* image = [NSImage imageWithSize:NSMakeSize(S, S)
                                        flipped:NO
                                 drawingHandler:^BOOL(NSRect rect) {
            NSBezierPath* path = [NSBezierPath bezierPath];
            // 4-way arrow glyph: plus-shaped body with a triangular arrowhead
            // at each tip. Coordinates trace a single closed outline clockwise
            // starting from the top tip. Origin is bottom-left (macOS default).
            [path moveToPoint:NSMakePoint(12, 22)];   // top tip
            [path lineToPoint:NSMakePoint(16, 18)];
            [path lineToPoint:NSMakePoint(14, 18)];
            [path lineToPoint:NSMakePoint(14, 14)];
            [path lineToPoint:NSMakePoint(18, 14)];
            [path lineToPoint:NSMakePoint(18, 16)];
            [path lineToPoint:NSMakePoint(22, 12)];   // right tip
            [path lineToPoint:NSMakePoint(18, 8)];
            [path lineToPoint:NSMakePoint(18, 10)];
            [path lineToPoint:NSMakePoint(14, 10)];
            [path lineToPoint:NSMakePoint(14, 6)];
            [path lineToPoint:NSMakePoint(16, 6)];
            [path lineToPoint:NSMakePoint(12, 2)];    // bottom tip
            [path lineToPoint:NSMakePoint(8, 6)];
            [path lineToPoint:NSMakePoint(10, 6)];
            [path lineToPoint:NSMakePoint(10, 10)];
            [path lineToPoint:NSMakePoint(6, 10)];
            [path lineToPoint:NSMakePoint(6, 8)];
            [path lineToPoint:NSMakePoint(2, 12)];    // left tip
            [path lineToPoint:NSMakePoint(6, 16)];
            [path lineToPoint:NSMakePoint(6, 14)];
            [path lineToPoint:NSMakePoint(10, 14)];
            [path lineToPoint:NSMakePoint(10, 18)];
            [path lineToPoint:NSMakePoint(8, 18)];
            [path closePath];

            // White fill, black outline — readable on any background.
            [[NSColor whiteColor] set];
            [path fill];
            [[NSColor blackColor] set];
            [path setLineWidth:1.0];
            [path stroke];
            return YES;
        }];
        sCursor = [[NSCursor alloc] initWithImage:image
                                          hotSpot:NSMakePoint(12, 12)];
    });
    return sCursor;
}

NSCursor* MagerieCursorForStyle(const std::string& style) {
    if (style == "none") return nil;
    if (style == "pointer") return [NSCursor pointingHandCursor];
    if (style == "text") return [NSCursor IBeamCursor];
    if (style == "move") return MagerieMoveCursor();
    if (style == "grab") return [NSCursor openHandCursor];
    if (style == "grabbing") return [NSCursor closedHandCursor];
    if (style == "crosshair") return [NSCursor crosshairCursor];
    if (style == "not-allowed") return [NSCursor operationNotAllowedCursor];
    if (style == "col-resize" || style == "ew-resize" || style == "e-resize" || style == "w-resize") return [NSCursor resizeLeftRightCursor];
    if (style == "row-resize" || style == "ns-resize" || style == "n-resize" || style == "s-resize") return [NSCursor resizeUpDownCursor];
    return [NSCursor arrowCursor];
}

// A cursor's image as the window server shows it at `scale` pixels a point:
// drawn from its NSImage at that scale (the image picks its matching
// representation), premultiplied sRGB, hotspot in pixels from the top left.
static bool MagerieCursorImage(NSCursor* cursor, float scale, magerie::CursorImage* out) {
    NSImage* image = cursor.image;
    const NSSize size = image.size;
    if (!image || size.width <= 0 || size.height <= 0 || scale <= 0) return false;
    const int w = static_cast<int>(std::ceil(size.width * scale)), h = static_cast<int>(std::ceil(size.height * scale));
    out->rgba.assign(static_cast<size_t>(w) * h * 4, 0);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(out->rgba.data(), w, h, 8, static_cast<size_t>(w) * 4, space,
                                             kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(space);
    if (!ctx) return false;
    CGContextScaleCTM(ctx, scale, scale);
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithCGContext:ctx flipped:NO]];
    [image drawInRect:NSMakeRect(0, 0, size.width, size.height) fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1.0];
    [NSGraphicsContext restoreGraphicsState];
    CGContextRelease(ctx);
    out->premultiplied = true;
    out->width = w;
    out->height = h;
    out->hotX = static_cast<float>(cursor.hotSpot.x * scale);
    out->hotY = static_cast<float>(cursor.hotSpot.y * scale);
    out->scale = scale;
    return true;
}

bool MagerieSystemCursorImage(const std::string& style, float scale, magerie::CursorImage* out) {
    // A drag from another app: the OS's drag cursors and the count.
    if (style.rfind("drag-count:", 0) == 0) return MagerieDragCountImage(std::atoi(style.c_str() + 11), scale, out);
    NSCursor* cursor = style == "drag-copy" ? [NSCursor dragCopyCursor]
                       : style == "drag-link" ? [NSCursor dragLinkCursor]
                       : style == "drag"      ? [NSCursor arrowCursor]
                                              : MagerieCursorForStyle(style);
    return cursor && MagerieCursorImage(cursor, scale, out);
}
