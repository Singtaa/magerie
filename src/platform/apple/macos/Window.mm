#import "platform/apple/macos/Window.h"
#import "platform/apple/macos/MetalView.h"
#import "platform/apple/macos/MagerieExternalDrag.h"
#import "platform/apple/macos/MagerieCursorImages.h"
#import <QuartzCore/QuartzCore.h>
#import <ImageIO/ImageIO.h>
#include <algorithm>
#include <cmath>
#include <dlfcn.h>
#include "app/App.h"
#include "runtime/TestConfig.h"
#include "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/AppleWebVideoPlayer.h"
#import "platform/apple/macos/AppleWindowVideo.h"
#include "platform/apple/shared/CoreTextEngine.h"
#include "platform/apple/shared/AppleAppIdentity.h"
#include "platform/apple/shared/AppleForeignWindowWatch.h"
#include "fs/FileSystem.h"
#include "runtime/AgentRuntimeFile.h"

// This window as the window server composites it, AppKit's frame and titlebar
// drawing included (dev/test injection: App::CaptureWindow). A process may
// capture its own windows without the Screen Recording permission.
// CGWindowListCreateImage is obsoleted in the macOS 15 SDK but still exported,
// so it is looked up at run time; ScreenCaptureKit has no synchronous
// equivalent. Only the part of the window on a display is captured. NULL when
// the lookup or the capture fails.
// A keybinding's key (normalizeShortcut's lowercase name) as a menu key
// equivalent; "" for one the menu bar does not show.
static NSString* MagerieMenuKeyEquivalent(const std::string& key) {
    if (key.size() == 1) return [NSString stringWithUTF8String:key.c_str()] ?: @"";
    auto fn = [](unichar c) { return [NSString stringWithCharacters:&c length:1]; };
    static NSDictionary<NSString*, NSString*>* named = @{
        @"space": @" ", @"enter": @"\r", @"return": @"\r", @"tab": @"\t",
        @"escape": fn(0x1b), @"backspace": fn(NSBackspaceCharacter), @"delete": fn(NSBackspaceCharacter),
        @"arrowup": fn(NSUpArrowFunctionKey), @"arrowdown": fn(NSDownArrowFunctionKey),
        @"arrowleft": fn(NSLeftArrowFunctionKey), @"arrowright": fn(NSRightArrowFunctionKey),
    };
    return named[[NSString stringWithUTF8String:key.c_str()] ?: @""] ?: @"";
}

static CGImageRef MagerieCopyWindowImage(NSWindow* window) {
    typedef CGImageRef (*CreateImageFn)(CGRect, CGWindowListOption, CGWindowID, CGWindowImageOption);
    static CreateImageFn createImage = (CreateImageFn)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    if (!createImage || window.windowNumber <= 0) return NULL;
    return createImage(CGRectNull, kCGWindowListOptionIncludingWindow, (CGWindowID)window.windowNumber,
                       kCGWindowImageBoundsIgnoreFraming | kCGWindowImageBestResolution);
}

@implementation MagerieWindow {
    std::unique_ptr<magerie::App> _app;
    std::unique_ptr<magerie::MetalRenderer> _renderer;
    std::unique_ptr<magerie::CoreTextEngine> _textEngine;
    NSRect _frameBeforeZoom;
    NSRect _frameBeforeFullScreen;
    NSCursor* _customCursor;  // Cached custom hardware cursor (brush circle etc.)
    BOOL _cursorHidden;       // The "none" style hid it (for the test probe)
}

- (instancetype)initWithFrame:(NSRect)frame {
    return [self initWithFrame:frame documentFilePath:nil];
}

- (void)beginSheet:(NSWindow*)sheet completionHandler:(void (^)(NSModalResponse))completionHandler {
    if (!magerie::g_testConfig.WindowlessMacTest()) {
        [super beginSheet:sheet completionHandler:completionHandler];
        return;
    }
    // AppKit orders the sheet and the board onto the display together.
    magerie::RecordSuppressedForeignWindow(sheet, "sheet");
    if (completionHandler) {
        dispatch_async(dispatch_get_main_queue(), ^{ completionHandler(NSModalResponseCancel); });
    }
}

- (void)beginCriticalSheet:(NSWindow*)sheet completionHandler:(void (^)(NSModalResponse))completionHandler {
    if (magerie::g_testConfig.WindowlessMacTest()) {
        [self beginSheet:sheet completionHandler:completionHandler];
    } else {
        [super beginCriticalSheet:sheet completionHandler:completionHandler];
    }
}

- (instancetype)initWithFrame:(NSRect)frame documentFilePath:(NSString*)path {
    NSUInteger styleMask = NSWindowStyleMaskTitled |
                           NSWindowStyleMaskClosable |
                           NSWindowStyleMaskMiniaturizable |
                           NSWindowStyleMaskResizable |
                           NSWindowStyleMaskFullSizeContentView;  // Content extends into titlebar

    self = [super initWithContentRect:frame
                            styleMask:styleMask
                              backing:NSBackingStoreBuffered
                                defer:NO];

    if (self) {
        self.title = magerie::AppDisplayName();
        self.delegate = self;
        self.releasedWhenClosed = NO;  // ARC manages lifetime via NSWindowController
        self.minSize = NSMakeSize(400, 300);

        // Custom titlebar appearance
        self.titlebarAppearsTransparent = YES;
        self.titleVisibility = NSWindowTitleHidden;

        // Nudge traffic lights slightly from default position
        [self nudgeTrafficLights];

        // Create Metal view
        self.metalView = [[MetalView alloc] initWithFrame:frame];
        self.contentView = self.metalView;
        [self applyTitlebarEdgeForNativeTitlebar:NO];
        [self.metalView setWindow:self];

        // Create renderer and text engine
        id<MTLDevice> device = self.metalView.device;
        _renderer = std::make_unique<magerie::MetalRenderer>((__bridge void*)device, (__bridge void*)self.metalView);
        _textEngine = std::make_unique<magerie::CoreTextEngine>((__bridge void*)device);

        // Create and initialize app
        _app = std::make_unique<magerie::App>();
        // Its dialogs are sheets on this window, not the key window (#748):
        // the window owns its App, so the pointer outlives every use.
        _app->SetDialogParentWindow((__bridge void*)self);
        // Live video players are views over the board (core/webvideo).
        _app->SetWebVideoPlayer(std::make_unique<magerie::AppleWebVideoPlayer>((__bridge void*)self.metalView));
        _app->SetWindowVideoCapture(magerie::MakeAppleWindowVideo((__bridge void*)self));

        // Set document file path before JS initialization so JS can read it on mount
        if (path.length > 0) {
            _app->SetDocumentFilePath(path.UTF8String);
        }

        // Register callback for titlebar mode changes from JS
        __weak MagerieWindow* weakSelf = self;
        _app->SetTitlebarModeCallback([weakSelf](bool useNative) {
            dispatch_async(dispatch_get_main_queue(), ^{
                MagerieWindow* strongSelf = weakSelf;
                if (strongSelf) {
                    [strongSelf setNativeTitlebarMode:useNative ? YES : NO];
                }
            });
        });

        // Test listNativeMenuCommands: the menu bridge's action table (#922 H9).
        _app->SetNativeMenuCommandsCallback([] {
            std::vector<std::string> types;
            for (NSString* type in [MetalView menuCommandTypes]) types.emplace_back(type.UTF8String);
            return types;
        });
        // Test inspectNativeMenuItem: the item validated as the menu validates
        // it, through this window's responder chain (tests run in the
        // background, where no window is key).
        _app->SetNativeMenuItemCallback([weakSelf](const std::string& type) {
            magerie::NativeMenuItemState state;
            NSMenuItem* item = [MetalView menuItemForCommand:[NSString stringWithUTF8String:type.c_str()]];
            MagerieWindow* strongSelf = weakSelf;
            if (!item || !strongSelf) return state;
            state.found = true;
            id target = [MetalView menuTargetForItem:item window:strongSelf];
            state.enabled = target && (![target respondsToSelector:@selector(validateMenuItem:)] || [target validateMenuItem:item]);
            state.hidden = item.hidden;
            state.shortcut.key = item.keyEquivalent.UTF8String;
            const NSEventModifierFlags mask = item.keyEquivalentModifierMask;
            state.shortcut.command = (mask & NSEventModifierFlagCommand) != 0;
            state.shortcut.shift = (mask & NSEventModifierFlagShift) != 0;
            state.shortcut.option = (mask & NSEventModifierFlagOption) != 0;
            state.shortcut.control = (mask & NSEventModifierFlagControl) != 0;
            state.keyRefusals = static_cast<int>([MetalView keyRefusalsForCommand:[NSString stringWithUTF8String:type.c_str()]]);
            return state;
        });
        // magerie.setMenuCommandShortcut: the live chord on the item that sends
        // the type, in the one process-shared menu bar. It labels the item;
        // performKeyEquivalent: still hands the chord to the keybindings.
        _app->SetMenuCommandShortcutCallback([](const std::string& type, const magerie::MenuShortcut& shortcut) {
            NSMenuItem* item = [MetalView menuItemForCommand:[NSString stringWithUTF8String:type.c_str()]];
            if (!item) return;
            item.keyEquivalent = MagerieMenuKeyEquivalent(shortcut.key);
            NSEventModifierFlags mask = 0;
            if (shortcut.command) mask |= NSEventModifierFlagCommand;
            if (shortcut.shift) mask |= NSEventModifierFlagShift;
            if (shortcut.option) mask |= NSEventModifierFlagOption;
            if (shortcut.control) mask |= NSEventModifierFlagControl;
            item.keyEquivalentModifierMask = mask;
        });
        // magerie.setMenuCommandHidden: the pair that toggles one state shows
        // only the item that applies.
        _app->SetMenuCommandHiddenCallback([](const std::string& type, bool hidden) {
            NSMenuItem* item = [MetalView menuItemForCommand:[NSString stringWithUTF8String:type.c_str()]];
            if (item) item.hidden = hidden;
        });

        // Dev/test injection (captureWindow / readWindowPixel): the window
        // with AppKit's own drawing, for checks the framebuffer cannot make
        // (the titlebar's top-edge line, applyTitlebarEdgeForNativeTitlebar:).
        _app->SetWindowCaptureCallback([weakSelf](const std::string& pngPath, magerie::WindowCapture* out) -> bool {
            MagerieWindow* strongSelf = weakSelf;
            if (!strongSelf) return false;
            if (out) out->opaque = strongSelf.isOpaque;   // known with no picture too
            // A locked screen or a sleeping display: the window server draws
            // nothing, and every capture comes back empty.
            NSDictionary* session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
            NSNumber* screenId = strongSelf.screen.deviceDescription[@"NSScreenNumber"];
            const char* unavailable = [session[@"CGSSessionScreenIsLocked"] boolValue] ? "the screen is locked"
                : (screenId && CGDisplayIsAsleep(screenId.unsignedIntValue)) ? "the display is asleep" : nullptr;
            if (unavailable) {
                if (out) out->unavailable = unavailable;
                return false;
            }
            CGImageRef image = MagerieCopyWindowImage(strongSelf);
            if (!image) {
                if (out) out->unavailable = "the window has no picture on a display";
                return false;
            }
            bool ok = true;
            if (!pngPath.empty()) {
                NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:pngPath.c_str()]];
                CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)url,
                    CFSTR("public.png"), 1, NULL);
                if (dest) {
                    CGImageDestinationAddImage(dest, image, NULL);
                    ok = CGImageDestinationFinalize(dest);
                    CFRelease(dest);
                } else {
                    ok = false;
                }
            }
            if (out && ok) {
                const int w = (int)CGImageGetWidth(image);
                const int h = (int)CGImageGetHeight(image);
                out->width = w;
                out->height = h;
                out->wholeOnDisplay = strongSelf.screen && NSContainsRect(strongSelf.screen.frame, strongSelf.frame);
                out->rgba.assign((size_t)w * h * 4, 0);
                CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
                CGContextRef ctx = CGBitmapContextCreate(out->rgba.data(), w, h, 8, (size_t)w * 4, srgb,
                    (uint32_t)kCGImageAlphaPremultipliedLast | (uint32_t)kCGBitmapByteOrder32Big);
                CGColorSpaceRelease(srgb);
                if (ctx) {
                    // A bitmap context's memory is top row first.
                    CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), image);
                    CGContextRelease(ctx);
                    for (size_t i = 0; i < out->rgba.size(); i += 4) {
                        const uint8_t a = out->rgba[i + 3];
                        if (a == 0 || a == 255) continue;
                        for (int k = 0; k < 3; k++) out->rgba[i + k] = (uint8_t)std::min(255, (out->rgba[i + k] * 255 + a / 2) / a);
                    }
                } else {
                    ok = false;
                }
            }
            CGImageRelease(image);
            return ok;
        });

        // Register callback for cursor style changes from the element system.
        // Captures weakSelf so it can check/restore cached custom cursor.
        _app->SetCursorChangeCallback([weakSelf](const std::string& cursorStyle) {
            MagerieWindow* strongSelf = weakSelf;
            if (!strongSelf) return;

            // Unhide cursor in case it was hidden by "none" style
            [NSCursor unhide];
            strongSelf->_cursorHidden = NO;

            // When override is cleared (empty/default): restore custom cursor if one is active
            if (cursorStyle.empty() || cursorStyle == "default") {
                NSCursor* cursor = (strongSelf->_customCursor &&
                                    strongSelf->_app && strongSelf->_app->HasCustomCursor())
                    ? strongSelf->_customCursor
                    : [NSCursor arrowCursor];
                [strongSelf applyResolvedCursor:cursor];
                return;
            }

            if (cursorStyle == "none") {
                // Clear the cursor rect so when the user un-hides (mouses out
                // and back into the window), AppKit doesn't briefly flash
                // whatever cursor was last registered before settling on the
                // resolved one. [NSCursor hide] itself is process-global and
                // counts up; cursor rects don't fight it while hidden.
                strongSelf.metalView.currentCursor = nil;
                [strongSelf invalidateCursorRectsForView:strongSelf.metalView];
                [NSCursor hide];
                strongSelf->_cursorHidden = YES;
                return;
            }
            [strongSelf applyResolvedCursor:MagerieCursorForStyle(cursorStyle)];
        });

        // Register callback for custom hardware cursor (RGBA pixel data → NSCursor).
        // Caches the NSCursor so it can be restored after temporary cursor overrides.
        _app->SetCustomCursorCallback([weakSelf](const uint8_t* rgba, int width, int height, int hotspotX, int hotspotY) {
            MagerieWindow* strongSelf = weakSelf;
            if (!strongSelf) return;

            if (!rgba || width <= 0 || height <= 0) {
                // Clear cached custom cursor
                strongSelf->_customCursor = nil;
                return;
            }

            // Create NSBitmapImageRep from RGBA data
            NSBitmapImageRep* rep = [[NSBitmapImageRep alloc]
                initWithBitmapDataPlanes:nil
                              pixelsWide:width
                              pixelsHigh:height
                           bitsPerSample:8
                         samplesPerPixel:4
                                hasAlpha:YES
                                isPlanar:NO
                          colorSpaceName:NSDeviceRGBColorSpace
                            bitmapFormat:NSBitmapFormatAlphaNonpremultiplied
                             bytesPerRow:width * 4
                            bitsPerPixel:32];

            // Copy RGBA data into the bitmap
            memcpy(rep.bitmapData, rgba, width * height * 4);

            // The image in points: the bitmap at its pixels a point, so a 2x
            // bitmap is crisp on a 2x display.
            const CGFloat scale = strongSelf->_app ? strongSelf->_app->CustomCursorScale() : 1;
            rep.size = NSMakeSize(width / scale, height / scale);
            NSImage* image = [[NSImage alloc] initWithSize:rep.size];
            [image addRepresentation:rep];

            // Create and cache the cursor
            NSCursor* cursor = [[NSCursor alloc] initWithImage:image
                                                       hotSpot:NSMakePoint(hotspotX / scale, hotspotY / scale)];
            strongSelf->_customCursor = cursor;

            // Apply immediately (unless a cursor override is active)
            [NSCursor unhide];
            strongSelf->_cursorHidden = NO;
            [strongSelf applyResolvedCursor:cursor];
        });

        // The export's drawn cursor (record/ExportCursor.h): the window's
        // own cursors as images.
        _app->SetCursorImages(MagerieSystemCursorImage);

        // TEST ONLY (#899): magerie._sendNativeMessageForTests builds tablet
        // events here (MetalView, "Test-only tablet events"); the binding is
        // stripped outside --test / --dev-ui, as on Windows. Registered before
        // Initialize, which evaluates the bundle: a suite probes the sender
        // when its module loads (WinMain.cpp registers its own first too).
        __weak MetalView* testView = self.metalView;
        _app->SetNativeMessageSenderForTests([testView](uint32_t msg, uint64_t wParam, int64_t lParam) {
            MetalView* view = testView;
            return view ? static_cast<bool>([view sendTabletMessageForTests:msg wParam:wParam lParam:lParam]) : false;
        });
        // TEST ONLY: the OS key path (MetalView+OSKeys.mm).
        _app->SetOSKeySenderForTests([testView](const std::string& code, uint32_t modifiers, bool down) {
            MetalView* view = testView;
            return view ? static_cast<bool>([view sendOSKeyForTests:code modifiers:modifiers down:down]) : false;
        });
        _app->SetOSKeyLayoutSetterForTests([](const std::string& layoutId) {
            return static_cast<bool>([MetalView setOSKeyLayoutForTests:layoutId.empty() ? nil : @(layoutId.c_str())]);
        });
        __weak MagerieWindow* focusSelf = self;
        _app->SetOSFocusSenderForTests([focusSelf](bool focused, uint32_t held) {
            return static_cast<bool>([MetalView sendOSFocusForTests:focused window:focusSelf held:held]);
        });

        // TEST ONLY (#912): the cursor this window shows while the pointer is
        // over it (the one applyResolvedCursor last registered), named as the
        // Windows probe names it (#911), so a test or `magerie ui cursor`
        // reads it without the real pointer. The object counts stay -1: the
        // Mac has no GDI / USER handles.
        __weak MagerieWindow* probeSelf = self;
        _app->SetCursorStateProbeForTests([probeSelf] {
            magerie::CursorStateForTests s;
            MagerieWindow* strongSelf = probeSelf;
            if (!strongSelf) return s;
            NSCursor* c = strongSelf.metalView.currentCursor;
            if (!c) {
                s.cursor = strongSelf->_cursorHidden ? "none" : "arrow";
                return s;
            }
            if (c == strongSelf->_customCursor) {
                s.cursor = "custom";
                NSImageRep* rep = c.image.representations.firstObject;
                s.width = static_cast<int>(rep.pixelsWide);
                s.height = static_cast<int>(rep.pixelsHigh);
                return s;
            }
            const struct { NSCursor* cursor; const char* name; } kNames[] = {
                {[NSCursor arrowCursor], "arrow"}, {[NSCursor crosshairCursor], "crosshair"},
                {[NSCursor pointingHandCursor], "pointer"}, {[NSCursor IBeamCursor], "text"},
                {MagerieMoveCursor(), "move"}, {[NSCursor openHandCursor], "grab"},
                {[NSCursor closedHandCursor], "grabbing"}, {[NSCursor operationNotAllowedCursor], "not-allowed"},
                {[NSCursor resizeLeftRightCursor], "ew-resize"}, {[NSCursor resizeUpDownCursor], "ns-resize"},
            };
            s.cursor = "other";
            for (const auto& n : kNames) {
                if (c == n.cursor) { s.cursor = n.name; break; }
            }
            return s;
        });

        _app->Initialize(_renderer.get(), _textEngine.get());

        // Set initial size + backing scale through the same seam every later
        // scale change uses (#567).
        [self syncRendererToBacking];

        // Initialize zoom/fullscreen restore frames
        _frameBeforeZoom = frame;
        _frameBeforeFullScreen = frame;

        // Register window for drag-and-drop of file URLs
        [self registerForDraggedTypes:@[NSPasteboardTypeFileURL, NSFilenamesPboardType]];
        printf("[FileDrop] Window registered for drag types\n");

        // Observe app activation to detect OS font scale changes
        [[NSNotificationCenter defaultCenter] addObserver:self
                                                 selector:@selector(appDidBecomeActive:)
                                                     name:NSApplicationDidBecomeActiveNotification
                                                   object:nil];

        // System sleep and wake reach the App (video sessions pause, #762).
        // NSWorkspace posts them on its own center, not the default one.
        NSNotificationCenter* ws = [[NSWorkspace sharedWorkspace] notificationCenter];
        [ws addObserver:self selector:@selector(systemWillSleep:) name:NSWorkspaceWillSleepNotification object:nil];
        [ws addObserver:self selector:@selector(systemDidWake:) name:NSWorkspaceDidWakeNotification object:nil];
        // TEST ONLY: a Finder-like drag through the view's own destination.
        __weak MagerieWindow* weakDragSelf = self;
        _app->SetExternalDragInjectorForTests([weakDragSelf](const std::string& phase, float x, float y, const std::vector<std::string>& files) {
            MagerieWindow* strongSelf = weakDragSelf;
            return strongSelf && MagerieInjectExternalDrag(strongSelf.metalView, phase, x, y, files);
        });
        // TEST ONLY: deliver those very notifications, so a test runs this path.
        _app->SetPostSystemSleepForTests([](bool sleep) {
            NSNotificationCenter* center = [[NSWorkspace sharedWorkspace] notificationCenter];
            [center postNotificationName:(sleep ? NSWorkspaceWillSleepNotification : NSWorkspaceDidWakeNotification)
                                  object:[NSWorkspace sharedWorkspace]];
        });
    }

    return self;
}

- (void)appDidBecomeActive:(NSNotification*)notification {
    if (_app) {
        _app->RefreshFontScale();
    }
}

- (void)systemWillSleep:(NSNotification*)notification {
    if (_app) _app->OnSystemSleep();
}

- (void)systemDidWake:(NSNotification*)notification {
    if (_app) _app->OnSystemWake();
}

- (void)dealloc {
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    [[[NSWorkspace sharedWorkspace] notificationCenter] removeObserver:self];
}

- (void)shutdown {
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    [[[NSWorkspace sharedWorkspace] notificationCenter] removeObserver:self];
    if (_app) {
        _app->Shutdown();
        _app.reset();
    }
    _textEngine.reset();
    _renderer.reset();
}

- (magerie::App*)getApp {
    return _app.get();
}

// Cursor

// Apply a resolved NSCursor through the cursor-rect path so the change takes
// effect immediately, even when triggered from a React useEffect (i.e.
// outside any active mouse event). [cursor set] alone is unreliable in
// that context — AppKit only repaints the cursor on the next mouseMoved:.
// Re-registering the cursor rect via -invalidateCursorRectsForView: forces
// AppKit to discard the old rect and re-evaluate now.
- (void)applyResolvedCursor:(NSCursor*)cursor {
    if (!cursor) return;
    // [NSCursor set] is process-global. In multi-window mode, a background
    // window resolving its own hover-cursor would briefly stomp the key
    // window's cursor. The cursor-rect mirror is per-window, so AppKit will
    // pick up the right cursor when this window becomes key — skip the
    // global set if we're not key right now.
    if (self.isKeyWindow) {
        [cursor set];
    }
    self.metalView.currentCursor = cursor;
    [self invalidateCursorRectsForView:self.metalView];
}

// NSWindowDelegate

// One place that reconciles the renderer with the view's CURRENT backing
// store (#567). `_scale` drives the viewport, the scissor rect, every vertex
// position, shadow/glow radii, and readPixel, so it has to track the layer's
// contentsScale rather than only being sampled at init and on resize.
- (void)syncRendererToBacking {
    if (!_app || !_renderer) return;
    CGSize size = self.metalView.bounds.size;
    CGFloat scale = self.metalView.layer.contentsScale;
    if (scale <= 0.0) scale = 1.0;
    _renderer->SetScale(static_cast<float>(scale));
    _app->SetBackingScale(static_cast<float>(scale));
    // MetalRenderer expects logical pixels (multiplies by scale internally)
    _renderer->Resize(static_cast<int>(size.width),
                     static_cast<int>(size.height));
    _app->SetWindowSize(static_cast<int>(size.width),
                       static_cast<int>(size.height));
    _app->MarkWindowChanged();
}

- (void)windowDidResize:(NSNotification*)notification {
    [self syncRendererToBacking];

    if (self.titlebarAppearsTransparent) {
        [self nudgeTrafficLights];
    }
}

// Moving between displays with different backing scales does not necessarily
// produce a resize, so the scale has to be re-read here too. MetalView's
// viewDidChangeBackingProperties covers the same transition from the view
// side; both funnel into syncRendererToBacking, which is idempotent.
- (void)windowDidChangeScreen:(NSNotification*)notification {
    [self syncRendererToBacking];
}

- (void)windowDidBecomeKey:(NSNotification*)notification {
    // The instance the user touched last is the one a CLI outside the app
    // picks when several run (agent plan item 24).
    magerie::AgentRuntimeFile::NoteFocused(_app.get());
    if (_app) {
        _app->OnWindowFocus(true);
        _app->RefreshFontScale();
        _app->MarkWindowChanged();

        // Re-seed modifier state from the OS: flagsChanged: only fires while
        // the window is key, so modifier transitions that happened in another
        // app are invisible to us. Querying [NSEvent modifierFlags] returns
        // the global current state regardless of focus. A test host takes them
        // from the test instead: the real keyboard is whoever sits at the Mac
        // (#1097: an Option held there turned a brush into the eyedropper).
        uint32_t mods = 0;
        if (magerie::g_testConfig.testMode) {
            mods = [MetalView heldModifiersForTests];
        } else {
            NSEventModifierFlags flags = [NSEvent modifierFlags];
            if (flags & NSEventModifierFlagShift)   mods |= magerie::Modifier::Shift;
            if (flags & NSEventModifierFlagControl) mods |= magerie::Modifier::Ctrl;
            if (flags & NSEventModifierFlagOption)  mods |= magerie::Modifier::Alt;
            if (flags & NSEventModifierFlagCommand) mods |= magerie::Modifier::Meta;
        }
        _app->OnModifierChanged(mods);
    }

    if (self.titlebarAppearsTransparent) {
        [self nudgeTrafficLights];
    }
}

- (void)windowDidResignKey:(NSNotification*)notification {
    // Window lost key status (alt+tab, modal, mission control, etc.).
    // A pointer capture held now is unreliable: fire LostCapture on the
    // captured element so it can clean up drag state. Also clear the tracked
    // modifier state: a release in another app never reaches flagsChanged:,
    // so it would stay stuck (in Alt-held mode, say).
    if (_app) {
        _app->OnWindowFocus(false);
        _app->NotifyPointerCaptureLost();
        _app->ReleaseHeldKeys();
    }
}

- (void)windowWillClose:(NSNotification*)notification {
    // Stop the display link and clean up before window is destroyed
    [self.metalView stopDisplayLink];
    [self shutdown];
}

// Custom Zoom Animation
// Override zoom to use custom animation that updates layout in real-time
// (System zoom animation doesn't call windowDidResize during animation)

- (void)zoom:(id)sender {
    NSRect startFrame = self.frame;
    NSRect targetFrame;

    if (self.isZoomed) {
        // Restore to previous frame
        targetFrame = _frameBeforeZoom;
    } else {
        // Save current frame before zooming
        _frameBeforeZoom = startFrame;
        // Zoom to fill screen (respecting menu bar and dock)
        targetFrame = [self.screen visibleFrame];
    }

    [self animateToFrame:targetFrame duration:0.2];
}

// Custom Fullscreen Animation
// Return self to enable custom fullscreen animation

- (NSArray<NSWindow*>*)customWindowsToEnterFullScreenForWindow:(NSWindow*)window {
    return @[self];
}

- (NSArray<NSWindow*>*)customWindowsToExitFullScreenForWindow:(NSWindow*)window {
    return @[self];
}

- (void)window:(NSWindow*)window startCustomAnimationToEnterFullScreenWithDuration:(NSTimeInterval)duration {
    _frameBeforeFullScreen = self.frame;
    NSRect targetFrame = self.screen.frame;
    [self animateToFrame:targetFrame duration:duration];
}

- (void)window:(NSWindow*)window startCustomAnimationToExitFullScreenWithDuration:(NSTimeInterval)duration {
    [self animateToFrame:_frameBeforeFullScreen duration:duration];
}

- (void)windowDidEnterFullScreen:(NSNotification*)notification {
    if (_app) {
        _app->NotifyFullScreenChange(true);
        _app->MarkWindowChanged();
    }
}

- (void)windowDidExitFullScreen:(NSNotification*)notification {
    if (self.titlebarAppearsTransparent) {
        [self nudgeTrafficLights];
    }
    if (_app) {
        _app->NotifyFullScreenChange(false);
        _app->MarkWindowChanged();
    }
}

// Shared Animation Helper

- (void)animateToFrame:(NSRect)targetFrame duration:(NSTimeInterval)duration {
    NSRect startFrame = self.frame;
    CFTimeInterval startTime = CACurrentMediaTime();

    NSTimer* animTimer = [NSTimer timerWithTimeInterval:1.0/120.0 repeats:YES block:^(NSTimer* timer) {
        CFTimeInterval elapsed = CACurrentMediaTime() - startTime;
        CGFloat t = MIN(1.0, elapsed / duration);

        // Ease in-out curve
        t = t < 0.5 ? 2 * t * t : 1 - pow(-2 * t + 2, 2) / 2;

        // Interpolate frame
        NSRect frame = NSMakeRect(
            startFrame.origin.x + (targetFrame.origin.x - startFrame.origin.x) * t,
            startFrame.origin.y + (targetFrame.origin.y - startFrame.origin.y) * t,
            startFrame.size.width + (targetFrame.size.width - startFrame.size.width) * t,
            startFrame.size.height + (targetFrame.size.height - startFrame.size.height) * t
        );

        // setFrame:display:YES triggers windowDidResize: for layout update
        [self setFrame:frame display:YES];

        if (t >= 1.0) {
            [timer invalidate];
        }
    }];

    [[NSRunLoop mainRunLoop] addTimer:animTimer forMode:NSRunLoopCommonModes];
}

// Custom Titlebar Support

- (CGFloat)titlebarHeight {
    // Calculate the height of the titlebar area
    // This is the difference between the frame height and content layout rect height
    NSRect frameRect = [self frame];
    NSRect contentRect = [self contentLayoutRect];
    return frameRect.size.height - contentRect.size.height;
}

- (void)nudgeTrafficLights {
    NSButton* closeButton = [self standardWindowButton:NSWindowCloseButton];
    NSButton* minimizeButton = [self standardWindowButton:NSWindowMiniaturizeButton];
    NSButton* zoomButton = [self standardWindowButton:NSWindowZoomButton];
    if (!closeButton || !minimizeButton || !zoomButton) return;

    NSView* container = closeButton.superview;
    if (!container) return;

    CGFloat containerHeight = container.frame.size.height;
    CGFloat buttonHeight = closeButton.frame.size.height;

    // Default macOS position: centered in container, ~13px from left, 20px spacing
    const CGFloat defaultLeftMargin = 13.0;
    const CGFloat buttonSpacing = 20.0;
    CGFloat defaultY = (containerHeight - buttonHeight) / 2.0;

    // Nudge 4px extra from top and left
    const CGFloat extraInsetX = 2.0;
    const CGFloat extraInsetY = 4.0;
    CGFloat y = defaultY - extraInsetY;  // macOS Y goes up, so subtract to move down from top
    CGFloat baseX = defaultLeftMargin + extraInsetX;

    NSButton* buttons[] = { closeButton, minimizeButton, zoomButton };
    for (int i = 0; i < 3; i++) {
        NSRect frame = buttons[i].frame;
        frame.origin.x = baseX + buttonSpacing * i;
        frame.origin.y = y;
        buttons[i].frame = frame;
    }
}

// Titlebar Mode Configuration

// The window's top edge, and what a frame costs. The window is opaque: with
// one that is not, the window server blends the desktop into every frame, and
// the renderer's own passes wait for it on the GPU. But an opaque window with
// a transparent titlebar gets a light 1 pt line across its top from AppKit's
// titlebar decoration on macOS 26, drawn over the app's own titlebar: 153 and
// 84 over a 28 gray in the top two device rows (26.5.1), whatever the
// separator style, toolbar, shadow, appearance or background colour. So the
// custom titlebar hides that decoration view. Without one to hide, on 26 or
// later, the window goes clear, which also keeps the line off. The native
// titlebar (examples) is the system's own and keeps its decoration.
// Pinned by the golden path's launch step (scripts/golden-path.mjs).
static NSView* FindTitlebarDecoration(NSView* view) {
    if ([view.className isEqualToString:@"_NSTitlebarDecorationView"]) return view;
    for (NSView* child in view.subviews) {
        if (NSView* found = FindTitlebarDecoration(child)) return found;
    }
    return nil;
}

- (void)applyTitlebarEdgeForNativeTitlebar:(BOOL)useNative {
    NSView* decoration = FindTitlebarDecoration(self.contentView.superview);
    decoration.hidden = !useNative;
    BOOL lineStays = NO;
    if (@available(macOS 26.0, *)) lineStays = !useNative && !decoration;
    self.opaque = !lineStays;
    self.backgroundColor = lineStays ? NSColor.clearColor
        : useNative ? NSColor.windowBackgroundColor : [NSColor colorWithSRGBRed:0.11 green:0.11 blue:0.11 alpha:1];
}

- (void)setNativeTitlebarMode:(BOOL)useNative {
    if (useNative) {
        // Switch to native titlebar mode
        self.titlebarAppearsTransparent = NO;
        self.titleVisibility = NSWindowTitleVisible;
        self.title = magerie::AppDisplayName();
    } else {
        // Switch to custom titlebar mode (default)
        self.titlebarAppearsTransparent = YES;
        self.titleVisibility = NSWindowTitleHidden;
    }
    [self applyTitlebarEdgeForNativeTitlebar:useNative];

    // Force layout update
    if (_app) {
        _app->MarkWindowChanged();
    }
}

// Drag and Drop (NSDraggingDestination): a drag over the window but not the
// Metal view; the same as MetalView's (MagerieExternalDrag.h).

- (NSDragOperation)reportDrag:(id<NSDraggingInfo>)sender phase:(magerie::ExternalDrag::Phase)phase {
    const NSDragOperation op = MagerieDragOperation(sender);
    if (_app) _app->OnExternalDrag(MagerieExternalDragFrom(sender, self.metalView, phase, op));
    return op;
}
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender { return [self reportDrag:sender phase:magerie::ExternalDrag::Phase::Enter]; }
- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)sender { return [self reportDrag:sender phase:magerie::ExternalDrag::Phase::Move]; }
- (void)draggingExited:(id<NSDraggingInfo>)sender { [self reportDrag:sender phase:magerie::ExternalDrag::Phase::Exit]; }
- (void)draggingEnded:(id<NSDraggingInfo>)sender { [self reportDrag:sender phase:magerie::ExternalDrag::Phase::Exit]; }

- (BOOL)prepareForDragOperation:(id<NSDraggingInfo>)sender {
    return YES;
}

- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
    std::vector<std::string> files;
    float x = 0, y = 0;
    if (!MagerieDroppedFiles(sender, self.metalView, &files, &x, &y)) return NO;
    if (_app) _app->OnFileDrop(files, x, y);
    return YES;
}

@end
