// AppleVoiceWindow: see the header. Everything here runs on the main thread
// (the picker's, the stream's and the screenshot's callbacks hop back to it),
// and every event reaches JS through MainThreadQueue, never inside a call.

#import <AVFoundation/AVFoundation.h>
#import <Cocoa/Cocoa.h>
#import <ImageIO/ImageIO.h>
#import <QuartzCore/QuartzCore.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <Carbon/Carbon.h>

#include "platform/apple/macos/AppleVoiceWindow.h"

#include "async/MainThreadQueue.h"

#include <algorithm>
#include <cmath>
#include <memory>
#include <mutex>
#include <string>

namespace {

// The events' way out: emptied at Off, so a post on its way after it reaches no one.
struct Slot {
    std::function<void(const std::string&)> events;
};

// The video's longer side at most, pixels; the still's.
const double kVideoSide = 1280;
const double kStillSide = 2560;
// Ticks a second while something shows or is recorded: the window followed, the
// pointer every third. Picked and idle, twice: only whether it is still there.
const double kTick = 60;
const double kIdleTick = 2;
// The talk key's modifiers up this many ticks while talking: its release was missed.
const int kTalkLost = 20;

std::string Describe(NSError* error) {
    return error ? std::string(error.localizedDescription.UTF8String ?: "unknown error") : std::string("unknown error");
}

NSString* Json(NSDictionary* object) {
    NSData* data = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
    return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : @"{}";
}

int Even(double v) {
    return std::max(2, static_cast<int>(std::lround(v / 2)) * 2);
}

// The window's frame on screen in Cocoa terms (bottom left of the first
// screen), whether it is on screen and its title (a browser's follows its
// tab), from the window server; false when it is gone.
bool WindowFrame(CGWindowID windowID, NSRect* frame, bool* onScreen, NSString** title = nullptr) {
    CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, windowID);
    if (!list) return false;
    bool found = false;
    if (CFArrayGetCount(list) > 0) {
        NSDictionary* info = (__bridge NSDictionary*)CFArrayGetValueAtIndex(list, 0);
        CGRect bounds;
        if (CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)info[(__bridge NSString*)kCGWindowBounds], &bounds)) {
            const CGFloat top = NSScreen.screens.firstObject.frame.size.height;
            *frame = NSMakeRect(bounds.origin.x, top - bounds.origin.y - bounds.size.height, bounds.size.width, bounds.size.height);
            *onScreen = [info[(__bridge NSString*)kCGWindowIsOnscreen] boolValue];
            if (title) *title = info[(__bridge NSString*)kCGWindowName] ?: @"";
            found = true;
        }
    }
    CFRelease(list);
    return found;
}

} // namespace

@interface MGVoiceWindow : NSObject <SCContentSharingPickerObserver, SCRecordingOutputDelegate, SCStreamDelegate>
- (bool)onWith:(std::shared_ptr<Slot>)slot;
- (void)off;
- (void)pick;
- (void)pickWindowNumber:(CGWindowID)windowID;
- (bool)startVideo:(NSString*)path fps:(int)fps;
- (void)stopVideo;
- (bool)still:(NSString*)path id:(int)stillID;
- (void)pill:(NSDictionary*)state;
- (void)talk:(BOOL)down;
- (void)feed:(NSDictionary*)act;
@end

static OSStatus MGVoiceHotKey(EventHandlerCallRef, EventRef event, void* context) {
    MGVoiceWindow* owner = (__bridge MGVoiceWindow*)context;
    const UInt32 kind = GetEventKind(event);
    [owner talk:kind == kEventHotKeyPressed];
    return noErr;
}

@implementation MGVoiceWindow {
    std::shared_ptr<Slot> _slot;
    SCContentFilter* _filter;
    CGWindowID _windowID;
    NSRect _frame;
    NSString* _title;
    NSString* _app;
    NSString* _bundle;
    pid_t _pid;
    bool _shown;
    NSPanel* _pill;
    NSTextField* _pillText;
    NSStackView* _pillRow;
    NSButton* _send;
    NSButton* _cancel;
    NSButton* _allow;
    NSButton* _deny;
    NSTimer* _tick;
    double _tickRate;
    long _ticks;
    EventHotKeyRef _hotKey;
    EventHandlerRef _handler;
    // The talk key is down; the ticks since its modifiers went up; fed, not pressed.
    BOOL _talking;
    int _talkLost;
    BOOL _talkFed;
    // The pill has nothing to say.
    BOOL _pillHidden;
    BOOL _recording;
    // The system's picker is up: nothing of ours over any window, or the
    // picker takes it for the window under the pointer (Magerie is left
    // out of the picker, so neither its pill nor a click picks anything).
    BOOL _systemPicking;
    NSPoint _lastPointer;
    SCStream* _stream;
    SCRecordingOutput* _output;
    NSString* _videoPath;
    BOOL _videoReported;
}

- (void)emit:(NSDictionary*)object {
    auto slot = _slot;
    if (!slot) return;
    std::string json = Json(object).UTF8String;
    magerie::MainThreadQueue::Post([slot, json] {
        if (slot->events) slot->events(json);
    });
}

- (bool)onWith:(std::shared_ptr<Slot>)slot {
    if (_slot) {
        // Another Magerie window takes it over, with the window picked.
        auto old = _slot;
        magerie::MainThreadQueue::Post([old] {
            if (old->events) old->events("{\"kind\":\"taken\"}");
            old->events = nullptr;
        });
        _slot = slot;
        _pillHidden = YES;
        [_pill orderOut:nil];
        if (_filter) [self tellPicked:YES];
        [self pace];
        return true;
    }
    _slot = slot;
    _pillHidden = YES;
    EventTypeSpec types[2] = {{kEventClassKeyboard, kEventHotKeyPressed}, {kEventClassKeyboard, kEventHotKeyReleased}};
    InstallApplicationEventHandler(&MGVoiceHotKey, 2, types, (__bridge void*)self, &_handler);
    const EventHotKeyID hotKeyID = {'MgVn', 1};
    const OSStatus status = RegisterEventHotKey(kVK_ANSI_V, controlKey | optionKey, hotKeyID, GetApplicationEventTarget(), 0, &_hotKey);
    if (status != noErr) {
        _hotKey = nullptr;
        [self emit:@{@"kind": @"error", @"message": @"Control-Option-V is taken by another app: the talk key cannot work."}];
    }
    SCContentSharingPicker* picker = SCContentSharingPicker.sharedPicker;
    SCContentSharingPickerConfiguration* config = [[SCContentSharingPickerConfiguration alloc] init];
    config.allowedPickerModes = SCContentSharingPickerModeSingleWindow;
    config.excludedBundleIDs = @[NSBundle.mainBundle.bundleIdentifier ?: @""];
    picker.defaultConfiguration = config;
    [picker addObserver:self];
    picker.active = YES;
    return true;
}

// The timer, no faster than what goes on needs: none with nothing picked and no key down.
- (void)pace {
    const double rate = !_slot ? 0 : _talking || (_filter && (_recording || !_pillHidden)) ? kTick : _filter ? kIdleTick : 0;
    if (rate == _tickRate) return;
    _tickRate = rate;
    [_tick invalidate];
    _tick = rate > 0 ? [NSTimer timerWithTimeInterval:1.0 / rate target:self selector:@selector(onTick) userInfo:nil repeats:YES] : nil;
    if (_tick) [[NSRunLoop mainRunLoop] addTimer:_tick forMode:NSRunLoopCommonModes];
}

- (void)off {
    [self stopVideo];
    [self unpick:nil];
    if (_hotKey) UnregisterEventHotKey(_hotKey);
    _hotKey = nullptr;
    if (_handler) RemoveEventHandler(_handler);
    _handler = nullptr;
    SCContentSharingPicker* picker = SCContentSharingPicker.sharedPicker;
    [picker removeObserver:self];
    picker.active = NO;
    if (_slot) _slot->events = nullptr;
    _slot.reset();
    _talking = NO;
    _systemPicking = NO;
    [self pace];
}

- (void)pick {
    if (!_slot) return;
    _systemPicking = YES;
    [self showPanels:NO];
    [SCContentSharingPicker.sharedPicker presentPickerUsingContentStyle:SCShareableContentStyleWindow];
}

- (void)pickerDone {
    _systemPicking = NO;
    [self follow];
}

- (void)showPanels:(bool)show {
    _shown = show;
    if (show && !_pillHidden) [_pill orderFrontRegardless];
    else [_pill orderOut:nil];
}

// A dev build's agent: the window by its number, without the picker (it
// needs the Screen Recording permission the picker does not).
- (void)pickWindowNumber:(CGWindowID)windowID {
    [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:YES completionHandler:^(SCShareableContent* content, NSError* error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            for (SCWindow* w in content.windows) {
                if (w.windowID != windowID) continue;
                [self picked:[[SCContentFilter alloc] initWithDesktopIndependentWindow:w] window:w];
                return;
            }
            [self emit:@{@"kind": @"error", @"message": [NSString stringWithFormat:@"No window %u to pick: %s", windowID, Describe(error).c_str()]}];
        });
    }];
}

- (void)contentSharingPicker:(SCContentSharingPicker*)picker didCancelForStream:(SCStream*)stream {
    dispatch_async(dispatch_get_main_queue(), ^{
        [self pickerDone];
        if (!self->_filter) [self emit:@{@"kind": @"unpicked", @"why": @"cancelled"}];
    });
}

- (void)contentSharingPicker:(SCContentSharingPicker*)picker didUpdateWithFilter:(SCContentFilter*)filter forStream:(SCStream*)stream {
    dispatch_async(dispatch_get_main_queue(), ^{
        self->_systemPicking = NO;
        SCWindow* window = filter.includedWindows.firstObject;
        if (!window) {
            [self emit:@{@"kind": @"error", @"message": @"Pick one window: the picker gave something else."}];
            return;
        }
        [self picked:filter window:window];
    });
}

- (void)contentSharingPickerStartDidFailWithError:(NSError*)error {
    std::string why = Describe(error);
    dispatch_async(dispatch_get_main_queue(), ^{
        [self pickerDone];
        [self emit:@{@"kind": @"error", @"message": [NSString stringWithFormat:@"The window picker could not open: %s", why.c_str()]}];
    });
}

- (void)picked:(SCContentFilter*)filter window:(SCWindow*)window {
    if (!_slot) return;
    [self stopVideo];
    _filter = filter;
    _windowID = window.windowID;
    _shown = false;
    _frame = NSZeroRect;
    bool onScreen = false;
    NSString* title = nil;
    WindowFrame(_windowID, &_frame, &onScreen, &title);
    _title = window.title ?: title ?: @"";
    _app = window.owningApplication.applicationName ?: @"";
    _bundle = window.owningApplication.bundleIdentifier ?: @"";
    _pid = window.owningApplication.processID;
    if (!_pill) [self makePill];
    [self tellPicked:NO];
    [self follow];
    [self pace];
}

- (void)tellPicked:(BOOL)kept {
    const CGFloat top = NSScreen.screens.firstObject.frame.size.height;
    [self emit:@{
        @"kind": @"picked",
        @"kept": @(kept),
        @"app": _app,
        @"bundle": _bundle,
        @"title": _title,
        @"pid": @(_pid),
        @"x": @(_frame.origin.x),
        @"y": @(top - NSMaxY(_frame)),
        @"width": @(_frame.size.width),
        @"height": @(_frame.size.height),
    }];
}

- (void)unpick:(NSString*)why {
    const bool had = _filter != nil;
    _filter = nil;
    _windowID = 0;
    [_pill orderOut:nil];
    _shown = false;
    if (had && why) [self emit:@{@"kind": @"unpicked", @"why": why}];
    [self pace];
}

- (void)makePill {
    const NSWindowCollectionBehavior behavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary |
        NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle;
    _pill = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, 320, 34) styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                         backing:NSBackingStoreBuffered defer:NO];
    _pill.opaque = NO;
    _pill.backgroundColor = NSColor.clearColor;
    _pill.hasShadow = YES;
    _pill.becomesKeyOnlyIfNeeded = YES;
    _pill.hidesOnDeactivate = NO;
    _pill.releasedWhenClosed = NO;
    _pill.collectionBehavior = behavior;
    _pill.level = NSFloatingWindowLevel + 1;
    NSVisualEffectView* back = [[NSVisualEffectView alloc] initWithFrame:NSMakeRect(0, 0, 320, 34)];
    back.material = NSVisualEffectMaterialHUDWindow;
    back.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    back.state = NSVisualEffectStateActive;
    back.wantsLayer = YES;
    back.layer.cornerRadius = 17;
    back.layer.masksToBounds = YES;
    back.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    _pillText = [NSTextField labelWithString:@"Voice Notes"];
    _pillText.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
    _pillText.textColor = NSColor.whiteColor;
    _pillText.lineBreakMode = NSLineBreakByTruncatingTail;
    [_pillText setContentCompressionResistancePriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
    _send = [self pillButton:@"Send" action:@selector(onSend)];
    _cancel = [self pillButton:@"Cancel" action:@selector(onCancel)];
    _allow = [self pillButton:@"Allow" action:@selector(onAllow)];
    _deny = [self pillButton:@"No" action:@selector(onDeny)];
    NSStackView* row = [NSStackView stackViewWithViews:@[_pillText, _allow, _deny, _send, _cancel]];
    _pillRow = row;
    row.orientation = NSUserInterfaceLayoutOrientationHorizontal;
    row.alignment = NSLayoutAttributeCenterY;
    row.spacing = 6;
    row.edgeInsets = NSEdgeInsetsMake(0, 14, 0, 8);
    row.translatesAutoresizingMaskIntoConstraints = NO;
    [back addSubview:row];
    [NSLayoutConstraint activateConstraints:@[
        [row.leadingAnchor constraintEqualToAnchor:back.leadingAnchor],
        [row.trailingAnchor constraintEqualToAnchor:back.trailingAnchor],
        [row.centerYAnchor constraintEqualToAnchor:back.centerYAnchor],
    ]];
    _pill.contentView = back;
    _send.hidden = YES;
    _cancel.hidden = YES;
    _allow.hidden = YES;
    _deny.hidden = YES;
}

- (NSButton*)pillButton:(NSString*)title action:(SEL)action {
    NSButton* b = [NSButton buttonWithTitle:title target:self action:action];
    b.bezelStyle = NSBezelStyleInline;
    b.controlSize = NSControlSizeSmall;
    // White on the dark pill: an inline button in a panel never key draws dimmed.
    b.attributedTitle = [[NSAttributedString alloc] initWithString:title attributes:@{
        NSFontAttributeName: [NSFont systemFontOfSize:11 weight:NSFontWeightSemibold],
        NSForegroundColorAttributeName: NSColor.whiteColor,
    }];
    return b;
}

- (void)onSend { [self emit:@{@"kind": @"pill", @"action": @"send"}]; }
- (void)onCancel { [self emit:@{@"kind": @"pill", @"action": @"cancel"}]; }
- (void)onAllow { [self emit:@{@"kind": @"pill", @"action": @"allow"}]; }
- (void)onDeny { [self emit:@{@"kind": @"pill", @"action": @"deny"}]; }

// The pill in the window's bottom right corner.
- (void)place {
    // As wide as its words and buttons, never wider than the window allows:
    // the words give way (truncated) before a button does.
    const CGFloat fit = std::ceil(_pillRow.fittingSize.width);
    const CGFloat room = std::max<CGFloat>(200, _frame.size.width - 24);
    const NSSize size = NSMakeSize(std::min(fit, room), 34);
    [_pill setFrame:NSMakeRect(NSMaxX(_frame) - size.width - 12, NSMinY(_frame) + 12, size.width, size.height) display:YES];
}

- (void)follow {
    if (!_filter) return;
    NSRect frame;
    bool onScreen = false;
    NSString* title = nil;
    if (!WindowFrame(_windowID, &frame, &onScreen, &title)) {
        [self unpick:@"closed"];
        return;
    }
    const bool moved = !NSEqualRects(frame, _frame);
    const bool retitled = title.length && ![title isEqualToString:_title];
    if (moved || !_shown) {
        _frame = frame;
        [self place];
    }
    if (retitled) _title = title;
    // The App Link matches pages and apps to the window by where it is and
    // what it is called (top-left points, as a browser's screenX).
    if (moved || retitled) {
        const CGFloat top = NSScreen.screens.firstObject.frame.size.height;
        [self emit:@{
            @"kind": @"window",
            @"title": _title,
            @"x": @(_frame.origin.x),
            @"y": @(top - NSMaxY(_frame)),
            @"width": @(_frame.size.width),
            @"height": @(_frame.size.height),
        }];
    }
    const bool show = onScreen && !_systemPicking;
    if (show != _shown) [self showPanels:show];
}

- (void)onTick {
    ++_ticks;
    [self follow];
    const NSEventModifierFlags flags = NSEvent.modifierFlags;
    const bool ctrlOpt = (flags & NSEventModifierFlagControl) && (flags & NSEventModifierFlagOption);
    // The hot key's release comes as an event; should one ever be missed,
    // the talk key's modifiers let go end the talk all the same.
    // A fed talk (a dev build's agent) holds no keys: only the person's has a release to miss.
    if (_talking && !_talkFed && !ctrlOpt) {
        if (++_talkLost >= kTalkLost) [self talk:NO];
    } else {
        _talkLost = 0;
    }
    if (_recording && _ticks % 3 == 0 && _filter && _shown) {
        const NSPoint m = NSEvent.mouseLocation;
        const double u = (m.x - _frame.origin.x) / std::max<CGFloat>(1, _frame.size.width);
        const double v = 1 - (m.y - _frame.origin.y) / std::max<CGFloat>(1, _frame.size.height);
        const NSPoint uv = NSMakePoint(u, v);
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1 && !NSEqualPoints(uv, _lastPointer)) {
            _lastPointer = uv;
            [self emit:@{@"kind": @"pointer", @"u": @(u), @"v": @(v)}];
        }
    }
}

- (void)talk:(BOOL)down {
    if (down == _talking) return;
    _talking = down;
    _talkLost = 0;
    _talkFed = NO;
    [self emit:@{@"kind": @"talk", @"down": @(down)}];
    [self pace];
}

- (void)pill:(NSDictionary*)state {
    if (!_pill) [self makePill];
    _pillText.stringValue = state[@"text"] ?: @"";
    const BOOL talking = [state[@"talking"] boolValue];
    _send.hidden = !talking;
    _cancel.hidden = !talking;
    // An app asks to add to the notes: Allow or No, once for it.
    const BOOL asking = [state[@"asking"] boolValue];
    _allow.hidden = !asking;
    _deny.hidden = !asking;
    _pillHidden = [state[@"hidden"] boolValue];
    if (_shown) {
        [self place];
        [self showPanels:true];
    }
    [self pace];
}

// The video ---------------------------------------------------------------

- (bool)startVideo:(NSString*)path fps:(int)fps {
    if (!_filter || _stream) return false;
    SCStreamConfiguration* config = [[SCStreamConfiguration alloc] init];
    const double scale = std::max(1.0f, _filter.pointPixelScale);
    double w = _filter.contentRect.size.width * scale, h = _filter.contentRect.size.height * scale;
    const double fit = std::min(1.0, kVideoSide / std::max(w, h));
    config.width = Even(w * fit);
    config.height = Even(h * fit);
    config.minimumFrameInterval = CMTimeMake(1, std::clamp(fps, 1, 30));
    config.showsCursor = YES;
    config.capturesAudio = NO;
    config.queueDepth = 4;
    config.ignoreShadowsSingleWindow = YES;
    _stream = [[SCStream alloc] initWithFilter:_filter configuration:config delegate:self];
    SCRecordingOutputConfiguration* rc = [[SCRecordingOutputConfiguration alloc] init];
    [[NSFileManager defaultManager] createDirectoryAtPath:path.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:nil error:nil];
    [[NSFileManager defaultManager] removeItemAtPath:path error:nil];
    rc.outputURL = [NSURL fileURLWithPath:path];
    rc.outputFileType = AVFileTypeMPEG4;
    rc.videoCodecType = AVVideoCodecTypeH264;
    _output = [[SCRecordingOutput alloc] initWithConfiguration:rc delegate:self];
    NSError* error = nil;
    if (![_stream addRecordingOutput:_output error:&error]) {
        [self emit:@{@"kind": @"video", @"ok": @NO, @"path": path, @"error": @(Describe(error).c_str())}];
        _stream = nil;
        _output = nil;
        return false;
    }
    _videoPath = path;
    _videoReported = NO;
    _recording = YES;
    [self pace];
    SCStream* stream = _stream;
    [stream startCaptureWithCompletionHandler:^(NSError* startError) {
        if (!startError) return;
        std::string why = Describe(startError);
        dispatch_async(dispatch_get_main_queue(), ^{ [self videoDone:NO error:@(why.c_str())]; });
    }];
    return true;
}

- (void)stopVideo {
    _recording = NO;
    [self pace];
    if (!_stream) return;
    SCStream* stream = _stream;
    [stream stopCaptureWithCompletionHandler:^(NSError* error) {
        // The recording's own finish says it is written; this is the floor.
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            if (self->_stream == stream) [self videoDone:YES error:nil];
        });
    }];
}

- (void)videoDone:(BOOL)ok error:(NSString*)error {
    if (_videoReported || !_videoPath) return;
    _videoReported = YES;
    NSDictionary* attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:_videoPath error:nil];
    const BOOL written = ok && attrs && [attrs fileSize] > 0;
    [self emit:@{@"kind": @"video", @"ok": @(written), @"path": _videoPath, @"error": error ?: (written ? @"" : @"No video was written.")}];
    _stream = nil;
    _output = nil;
    _videoPath = nil;
    _recording = NO;
    [self pace];
}

- (void)recordingOutputDidStartRecording:(SCRecordingOutput*)recordingOutput {
    dispatch_async(dispatch_get_main_queue(), ^{ [self emit:@{@"kind": @"videoStarted"}]; });
}

- (void)recordingOutput:(SCRecordingOutput*)recordingOutput didFailWithError:(NSError*)error {
    std::string why = Describe(error);
    dispatch_async(dispatch_get_main_queue(), ^{ [self videoDone:NO error:@(why.c_str())]; });
}

- (void)recordingOutputDidFinishRecording:(SCRecordingOutput*)recordingOutput {
    dispatch_async(dispatch_get_main_queue(), ^{ [self videoDone:YES error:nil]; });
}

- (void)stream:(SCStream*)stream didStopWithError:(NSError*)error {
    std::string why = Describe(error);
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self->_stream == stream) [self videoDone:NO error:@(why.c_str())];
    });
}

// A still ------------------------------------------------------------------

- (bool)still:(NSString*)path id:(int)stillID {
    if (!_filter) return false;
    SCStreamConfiguration* config = [[SCStreamConfiguration alloc] init];
    const double scale = std::max(1.0f, _filter.pointPixelScale);
    double w = _filter.contentRect.size.width * scale, h = _filter.contentRect.size.height * scale;
    const double fit = std::min(1.0, kStillSide / std::max(w, h));
    config.width = Even(w * fit);
    config.height = Even(h * fit);
    config.showsCursor = NO;
    config.ignoreShadowsSingleWindow = YES;
    [SCScreenshotManager captureImageWithFilter:_filter configuration:config completionHandler:^(CGImageRef image, NSError* error) {
        bool ok = false;
        std::string why = image ? "" : Describe(error);
        if (image) {
            [[NSFileManager defaultManager] createDirectoryAtPath:path.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:nil error:nil];
            CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:path], CFSTR("public.png"), 1, nullptr);
            if (dest) {
                CGImageDestinationAddImage(dest, image, nullptr);
                ok = CGImageDestinationFinalize(dest);
                CFRelease(dest);
            }
            if (!ok) why = "The still could not be written.";
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            [self emit:@{@"kind": @"still", @"id": @(stillID), @"ok": @(ok), @"path": path, @"error": @(why.c_str())}];
        });
    }];
    return true;
}

// A dev build's feed -------------------------------------------------------

- (void)feed:(NSDictionary*)act {
    NSString* kind = act[@"kind"];
    if ([kind isEqualToString:@"talk"]) {
        const BOOL down = [act[@"down"] boolValue];
        [self talk:down];
        _talkFed = down && _talking;
    } else if ([kind isEqualToString:@"pickWindow"]) {
        [self pickWindowNumber:(CGWindowID)[act[@"id"] unsignedIntValue]];
    } else if ([kind isEqualToString:@"pill"]) {
        [self emit:@{@"kind": @"pill", @"action": act[@"action"] ?: @""}];
    }
}

@end

namespace magerie {

namespace {

class AppleVoiceWindow final : public IVoiceWindow {
public:
    std::string Availability() override { return ""; }

    bool On(Events events) override {
        auto slot = std::make_shared<Slot>();
        slot->events = std::move(events);
        if (!_owner) _owner = [[MGVoiceWindow alloc] init];
        return [_owner onWith:slot];
    }

    void Off() override { [_owner off]; }
    void Pick() override { [_owner pick]; }
    void Unpick() override { [_owner unpick:nil]; }
    bool StartVideo(const std::string& path, int fps) override { return [_owner startVideo:@(path.c_str()) fps:fps]; }
    void StopVideo() override { [_owner stopVideo]; }
    bool Still(const std::string& path, int id) override { return [_owner still:@(path.c_str()) id:id]; }

    void Pill(const std::string& json) override {
        NSDictionary* state = Parse(json);
        if (state) [_owner pill:state];
    }

    std::string FrameAt(const std::string& video, double seconds, const std::string& png) override {
        AVURLAsset* asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:@(video.c_str())] options:nil];
        AVAssetImageGenerator* generator = [[AVAssetImageGenerator alloc] initWithAsset:asset];
        generator.appliesPreferredTrackTransform = YES;
        generator.requestedTimeToleranceBefore = CMTimeMakeWithSeconds(0.1, 600);
        generator.requestedTimeToleranceAfter = CMTimeMakeWithSeconds(0.1, 600);
        __block CGImageRef image = nullptr;
        __block std::string why;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [generator generateCGImageAsynchronouslyForTime:CMTimeMakeWithSeconds(std::max(0.0, seconds), 600)
                                      completionHandler:^(CGImageRef frame, CMTime, NSError* error) {
            if (frame) image = CGImageRetain(frame);
            else why = Describe(error);
            dispatch_semaphore_signal(done);
        }];
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC))) != 0) return "The video took too long to read.";
        if (!image) return "No frame there: " + why;
        NSString* out = @(png.c_str());
        [[NSFileManager defaultManager] createDirectoryAtPath:out.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:nil error:nil];
        CGImageDestinationRef dest = CGImageDestinationCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:out], CFSTR("public.png"), 1, nullptr);
        bool ok = false;
        if (dest) {
            CGImageDestinationAddImage(dest, image, nullptr);
            ok = CGImageDestinationFinalize(dest);
            CFRelease(dest);
        }
        CGImageRelease(image);
        return ok ? "" : "The frame could not be written.";
    }

    void Feed(const std::string& json) override {
        NSDictionary* act = Parse(json);
        if (act) [_owner feed:act];
    }

private:
    static NSDictionary* Parse(const std::string& json) {
        NSData* data = [NSData dataWithBytes:json.data() length:json.size()];
        id object = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        return [object isKindOfClass:[NSDictionary class]] ? object : nil;
    }

    MGVoiceWindow* _owner = nil;
};

} // namespace

std::unique_ptr<IVoiceWindow> MakeAppleVoiceWindow() {
    if (@available(macOS 15.2, *)) return std::make_unique<AppleVoiceWindow>();
    return MakeNullVoiceWindow("Voice Notes over another window needs macOS 15.2 or later.");
}

} // namespace magerie
