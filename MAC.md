# macOS Platform Notes

Under `src/platform/apple/`, `macos/` contains the app and window code, `shared/` contains the renderer and other platform services, and `speech/` contains the optional Swift code for Voice Notes.

## Document lifecycle (NSDocument)

- `MagerieDocument` (`src/platform/apple/macos/MagerieDocument.mm`) is the `NSDocument` subclass. `MagerieDocumentController` (`src/platform/apple/macos/main.mm`) subclasses `NSDocumentController` only to swallow open/reopen requests in `--test` mode (a stale URL would otherwise raise a blocking alert); normal runs call `super`. File menu (New / Open / Open Recent / Save / Save As / Revert / Close) and `.mage` file association route through it, so double-clicking a document auto-opens on macOS (Windows has no file association yet).
- Details: `src/platform/apple/macos/README.md`.

## Codesign gotchas

- Embed `Sparkle.framework` with `ditto` / `cp -R`, never `cmake -E copy_directory`: it dereferences the framework's top-level symlinks and breaks codesign.
- Sign inside-out (Sparkle helpers -> `Sparkle.framework` -> `Magerie.app`) with `scripts/sign.sh`; do not use `--deep`.

## Bundle ids: dev builds and try builds

- Every `MAGERIE_DEV_BUILD=ON` build (run.sh, test.sh, golden-path.sh) is `com.magerie.app.dev` with no Sparkle, so launching one never writes the preferences, caches or update state of the installed Magerie (macOS keys those by bundle id, not HOME). Release lanes build `OFF` and keep the real id.
- Path-keyed data follows the same split at runtime (`src/core/runtime/AppDataDir.h`): a dev build that does not carry the real id keeps its settings, recents and User Library in `~/.magerie-dev`, its crash backups in `$TMPDIR/magerie-session-dev` and its drafts as `magerie-dev-draft-*`, so a `./run.sh` with the real HOME never fills the installed app's recents or offers a dead dev instance. A staged build (real id) uses `~/.magerie`. Agent discovery (`~/.magerie/run`, the MCP token) is shared by every build.

## Window Resize Animations

### The Problem

When resizing a window by dragging edges/corners, `windowDidResize:` is called for every frame, allowing the UI layout to update in real-time. However, macOS system animations for **zoom** (double-click titlebar) and **fullscreen** (green button) do NOT call `windowDidResize:` during the animation - only once at the end. This causes the UI to "snap" to the new layout instead of smoothly transitioning.

### Failed Approaches

These approaches were tried and did not work:

1. **Polling bounds in render loop** - `self.bounds.size` doesn't update during system animations
2. **Using presentation layer** - `layer.presentationLayer.bounds` also doesn't update
3. **presentsWithTransaction + waitUntilScheduled** - Prevents visual glitches but doesn't trigger layout updates
4. **CFRunLoopPerformBlock with kCFRunLoopCommonModes** - Still doesn't receive size updates

### The Solution: Custom Window Animations

Use Apple's documented extension points to implement custom animations that call `setFrame:display:YES` in a timer loop. This method DOES trigger `windowDidResize:` for each frame.

#### Custom Zoom

Override the `zoom:` method:

```objc
@implementation MagerieWindow {
    NSRect _frameBeforeZoom;
}

- (void)zoom:(id)sender {
    NSRect startFrame = self.frame;
    NSRect targetFrame;

    if (self.isZoomed) {
        targetFrame = _frameBeforeZoom;
    } else {
        _frameBeforeZoom = startFrame;
        targetFrame = [self.screen visibleFrame];
    }

    [self animateToFrame:targetFrame duration:0.2];
}
```

#### Custom Fullscreen

Implement the custom fullscreen delegate methods:

```objc
// Tell macOS we handle the animation ourselves
- (NSArray<NSWindow*>*)customWindowsToEnterFullScreenForWindow:(NSWindow*)window {
    return @[self];
}

- (NSArray<NSWindow*>*)customWindowsToExitFullScreenForWindow:(NSWindow*)window {
    return @[self];
}

// Animate entering fullscreen
- (void)window:(NSWindow*)window startCustomAnimationToEnterFullScreenWithDuration:(NSTimeInterval)duration {
    _frameBeforeFullScreen = self.frame;
    NSRect targetFrame = self.screen.frame;
    [self animateToFrame:targetFrame duration:duration];
}

// Animate exiting fullscreen
- (void)window:(NSWindow*)window startCustomAnimationToExitFullScreenWithDuration:(NSTimeInterval)duration {
    [self animateToFrame:_frameBeforeFullScreen duration:duration];
}
```

#### Shared Animation Helper

```objc
- (void)animateToFrame:(NSRect)targetFrame duration:(NSTimeInterval)duration {
    NSRect startFrame = self.frame;
    CFTimeInterval startTime = CACurrentMediaTime();

    NSTimer* animTimer = [NSTimer timerWithTimeInterval:1.0/120.0 repeats:YES block:^(NSTimer* timer) {
        CFTimeInterval elapsed = CACurrentMediaTime() - startTime;
        CGFloat t = MIN(1.0, elapsed / duration);

        // Ease in-out curve
        t = t < 0.5 ? 2 * t * t : 1 - pow(-2 * t + 2, 2) / 2;

        NSRect frame = NSMakeRect(
            startFrame.origin.x + (targetFrame.origin.x - startFrame.origin.x) * t,
            startFrame.origin.y + (targetFrame.origin.y - startFrame.origin.y) * t,
            startFrame.size.width + (targetFrame.size.width - startFrame.size.width) * t,
            startFrame.size.height + (targetFrame.size.height - startFrame.size.height) * t
        );

        [self setFrame:frame display:YES];

        if (t >= 1.0) {
            [timer invalidate];
        }
    }];

    [[NSRunLoop mainRunLoop] addTimer:animTimer forMode:NSRunLoopCommonModes];
}
```

### Key Points

- **120Hz timer** for smooth animation (matches ProMotion displays)
- **NSRunLoopCommonModes** ensures timer runs during modal/tracking states
- **Ease-in-out curve** matches macOS animation conventions
- **setFrame:display:YES** triggers `windowDidResize:` each frame
- Save/restore frame for proper unzoom and exit-fullscreen behavior

### Trade-offs

- We own the animation curve instead of getting the exact system default
- Slightly more code to maintain
- Benefits: Full control over layout updates during animation, consistent behavior

This is the Apple-sanctioned approach - these delegate methods exist specifically for apps needing custom fullscreen/zoom behavior (video editors, DAWs, professional apps).


## macOS Custom Titlebar

Chrome/VS Code-style custom titlebar where content extends into the titlebar area.

### Key APIs

```objc
// Window style mask - fullSizeContentView extends content behind titlebar
NSUInteger styleMask = NSWindowStyleMaskTitled |
                       NSWindowStyleMaskClosable |
                       NSWindowStyleMaskMiniaturizable |
                       NSWindowStyleMaskResizable |
                       NSWindowStyleMaskFullSizeContentView;

// Make titlebar transparent
self.titlebarAppearsTransparent = YES;
self.titleVisibility = NSWindowTitleHidden;
```

### Native Titlebar Event Interception

**Problem:** Native macOS titlebar (~28px) intercepts mouse events BEFORE they reach your content view.

**Solution:** Override `mouseDownCanMoveWindow`:

```objc
// In MetalView.mm
- (BOOL)mouseDownCanMoveWindow {
    return NO;  // Disable native dragging - we handle it ourselves
}
```

### The windowDraggable Prop

```tsx
<View style={styles.titlebar} windowDraggable={true}>
    {/* Entire titlebar is draggable... */}
    <TabBar />  {/* ...except interactive elements */}
</View>
```

**How it works (in `App::IsPointInWindowDraggableRegion`):**

1. Hit test to find element under click
2. Walk UP tree from hit element to root
3. If **click handler first** -> don't drag
4. If **windowDraggable first** -> do drag

### Traffic Light Positioning

`MagerieWindow -nudgeTrafficLights` (`src/platform/apple/macos/Window.mm`) re-applies after resize and fullscreen exit:

```objc
- (void)nudgeTrafficLights {
    // close / minimize / zoom buttons; their superview is the titlebar container
    CGFloat defaultY = (containerHeight - buttonHeight) / 2.0;
    CGFloat y = defaultY - 4.0;          // 4px down from the default (macOS Y goes up)
    CGFloat baseX = 13.0 + 2.0;          // default 13px margin + 2px
    // buttons[i].frame.origin = (baseX + 20 * i, y)
}
```

### Double-Click to Maximize

```objc
if (app->IsPointInWindowDraggableRegion(point.x, point.y)) {
    if (event.clickCount == 2) {
        [_parentWindow zoom:nil];
        return;
    }
    [_parentWindow performWindowDragWithEvent:event];
    return;
}
```

## macOS Trackpad Input

**Scroll events (`scrollWheel:`):**
- `hasPreciseScrollingDeltas == YES` = trackpad (use raw deltas)
- `hasPreciseScrollingDeltas == NO` = mouse wheel (multiply by ~10)
- Two-finger scroll comes through `scrollWheel:`, not raw touch events
- Don't use NSPanGestureRecognizer for two-finger panning

**Magnify events (`magnifyWithEvent:`):**
- Pinch-to-zoom comes through `magnifyWithEvent:`
- `magnification` is a delta (positive = zoom in)

**Key insight:** macOS consumes trackpad gestures at system level. Use high-level gesture events (`scrollWheel:`, `magnifyWithEvent:`, `rotateWithEvent:`).

Windows counterparts of the custom chrome and input handling: the code in `src/platform/windows/`; the measurements behind it are in [docs/windows-notes.md](docs/windows-notes.md).
