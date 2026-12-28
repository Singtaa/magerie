#pragma once

#import <Cocoa/Cocoa.h>

namespace magerie {
    class App;
}

@class MetalView;

@interface MagerieWindow : NSWindow <NSWindowDelegate, NSDraggingDestination>

@property (nonatomic, strong) MetalView* metalView;

- (instancetype)initWithFrame:(NSRect)frame;
- (instancetype)initWithFrame:(NSRect)frame documentFilePath:(NSString* _Nullable)path;
- (void)shutdown;
- (magerie::App*)getApp;

// Push the view's CURRENT backing scale + logical size into the renderer and
// the app (#567). Called on resize, on a backing-scale change (display move,
// scaling-mode change), and on a screen change - the renderer's `_scale` feeds
// every device-space conversion, so a stale value renders the whole window at
// the wrong resolution.
- (void)syncRendererToBacking;

// Custom titlebar support
- (CGFloat)titlebarHeight;
- (void)nudgeTrafficLights;

// Titlebar mode configuration
// Set to YES to use native titlebar (for standalone example files)
// Set to NO to use custom titlebar (default, for main app)
- (void)setNativeTitlebarMode:(BOOL)useNative;

@end
