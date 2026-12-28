// The OS key path on the Mac, a MetalView category (docs/testing-api.md,
// "The OS Key Path"): a key built as the OS builds it and routed by AppKit
// itself, and what Cmd+Tab posts. In the app's own process: no permission
// to post events, and the keyboard is never taken from the person at the Mac.
// Test-only: Window.mm registers both with App, and the bindings exist only
// under --test / --dev-ui.

#import "platform/apple/macos/MetalView.h"
#import "platform/apple/macos/Window.h"
#include <Carbon/Carbon.h>
#include <string>
#include <unordered_map>
#include "input/KeyboardEvent.h"
#include "runtime/TestConfig.h"

// KeyboardEvent.code to the Mac's virtual key code, for the keys a test
// presses. -1: not one of them.
static int MagerieMacKeyCode(const std::string& code) {
    static const std::unordered_map<std::string, int> table = {
        {"KeyA", kVK_ANSI_A}, {"KeyB", kVK_ANSI_B}, {"KeyC", kVK_ANSI_C}, {"KeyD", kVK_ANSI_D},
        {"KeyE", kVK_ANSI_E}, {"KeyF", kVK_ANSI_F}, {"KeyG", kVK_ANSI_G}, {"KeyH", kVK_ANSI_H},
        {"KeyI", kVK_ANSI_I}, {"KeyJ", kVK_ANSI_J}, {"KeyK", kVK_ANSI_K}, {"KeyL", kVK_ANSI_L},
        {"KeyM", kVK_ANSI_M}, {"KeyN", kVK_ANSI_N}, {"KeyO", kVK_ANSI_O}, {"KeyP", kVK_ANSI_P},
        {"KeyQ", kVK_ANSI_Q}, {"KeyR", kVK_ANSI_R}, {"KeyS", kVK_ANSI_S}, {"KeyT", kVK_ANSI_T},
        {"KeyU", kVK_ANSI_U}, {"KeyV", kVK_ANSI_V}, {"KeyW", kVK_ANSI_W}, {"KeyX", kVK_ANSI_X},
        {"KeyY", kVK_ANSI_Y}, {"KeyZ", kVK_ANSI_Z},
        {"Digit0", kVK_ANSI_0}, {"Digit1", kVK_ANSI_1}, {"Digit2", kVK_ANSI_2}, {"Digit3", kVK_ANSI_3},
        {"Digit4", kVK_ANSI_4}, {"Digit5", kVK_ANSI_5}, {"Digit6", kVK_ANSI_6}, {"Digit7", kVK_ANSI_7},
        {"Digit8", kVK_ANSI_8}, {"Digit9", kVK_ANSI_9},
        {"Minus", kVK_ANSI_Minus}, {"Equal", kVK_ANSI_Equal}, {"Slash", kVK_ANSI_Slash},
        {"BracketLeft", kVK_ANSI_LeftBracket}, {"BracketRight", kVK_ANSI_RightBracket},
        {"Semicolon", kVK_ANSI_Semicolon}, {"Quote", kVK_ANSI_Quote}, {"Backslash", kVK_ANSI_Backslash},
        {"Comma", kVK_ANSI_Comma}, {"Period", kVK_ANSI_Period}, {"Backquote", kVK_ANSI_Grave},
        {"Space", kVK_Space}, {"Enter", kVK_Return}, {"Tab", kVK_Tab}, {"Escape", kVK_Escape},
        {"Backspace", kVK_Delete}, {"Delete", kVK_ForwardDelete},
        {"ArrowLeft", kVK_LeftArrow}, {"ArrowRight", kVK_RightArrow},
        {"ArrowUp", kVK_UpArrow}, {"ArrowDown", kVK_DownArrow},
        {"Home", kVK_Home}, {"End", kVK_End}, {"PageUp", kVK_PageUp}, {"PageDown", kVK_PageDown},
        {"F1", kVK_F1}, {"F2", kVK_F2}, {"F3", kVK_F3}, {"F4", kVK_F4}, {"F5", kVK_F5}, {"F6", kVK_F6},
        {"F7", kVK_F7}, {"F8", kVK_F8}, {"F9", kVK_F9}, {"F10", kVK_F10}, {"F11", kVK_F11}, {"F12", kVK_F12},
    };
    auto it = table.find(code);
    return it == table.end() ? -1 : it->second;
}

// The layout a test host types on (#1112). The input source selected at the
// Mac is the person's, shared by every process: with Pinyin selected its
// layout types 【 】 on the bracket keys (a Cmd chord stays ASCII), so two
// test runs read the brackets unnamed at once. A test host types on U.S. on an
// ANSI keyboard unless a test names a layout; --dev-ui types on the current
// layout and keyboard, as a key pressed there would.
static NSString* s_layoutForTests = nil;

static TISInputSourceRef MagerieCopyLayoutById(NSString* layoutId) {
    NSArray* list = CFBridgingRelease(TISCreateInputSourceList(
        (__bridge CFDictionaryRef)@{(__bridge NSString*)kTISPropertyInputSourceID: layoutId}, true));
    for (id item in list) {
        TISInputSourceRef source = (__bridge TISInputSourceRef)item;
        if (TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)) return (TISInputSourceRef)CFRetain(source);
    }
    return nullptr;
}

static TISInputSourceRef MagerieCopyKeyLayout() {
    if (!magerie::g_testConfig.testMode) return TISCopyCurrentKeyboardLayoutInputSource();
    return MagerieCopyLayoutById(s_layoutForTests ?: @"com.apple.keylayout.US");
}

// LMGetKbdType is the keyboard last typed on, at the Mac too: a JIS one types
// @ and [ on the bracket keys.
static UInt8 MagerieKeyboardType() {
    return magerie::g_testConfig.testMode ? gestaltUSBAndyANSIKbd : LMGetKbdType();
}

// What the layout types for `keyCode` with `carbonModifiers` held, as the OS
// fills a key event's characters. Empty when the layout has no data.
static NSString* MagerieLayoutCharacters(int keyCode, UInt32 carbonModifiers) {
    TISInputSourceRef source = MagerieCopyKeyLayout();
    if (!source) return @"";
    CFDataRef data = (CFDataRef)TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
    NSString* out = @"";
    if (data) {
        const UCKeyboardLayout* layout = reinterpret_cast<const UCKeyboardLayout*>(CFDataGetBytePtr(data));
        UInt32 deadKeyState = 0;
        UniChar chars[8];
        UniCharCount length = 0;
        if (UCKeyTranslate(layout, static_cast<UInt16>(keyCode), kUCKeyActionDown, (carbonModifiers >> 8) & 0xFF,
                           MagerieKeyboardType(), kUCKeyTranslateNoDeadKeysBit, &deadKeyState, 8, &length, chars) == noErr) {
            out = [NSString stringWithCharacters:chars length:length];
        }
    }
    CFRelease(source);
    return out;
}

// The keys whose characters the layout does not give as a keyboard does:
// AppKit sends the arrows, Home, End, Page Up / Down, forward Delete and the
// F-keys as their function-key characters, with the Function flag (and the
// numeric-pad flag on the arrows), and Backspace as DEL. UCKeyTranslate gives
// control characters for them (0x1C-0x1F for the arrows, a backspace for
// Backspace), which MetalView does not name. 0: the layout's characters.
static unichar MagerieKeyboardCharacter(int keyCode, NSEventModifierFlags* flags) {
    const NSEventModifierFlags fn = NSEventModifierFlagFunction;
    const NSEventModifierFlags arrow = NSEventModifierFlagFunction | NSEventModifierFlagNumericPad;
    struct Key { int keyCode; unichar character; NSEventModifierFlags flags; };
    static const Key keys[] = {
        {kVK_LeftArrow, NSLeftArrowFunctionKey, arrow}, {kVK_RightArrow, NSRightArrowFunctionKey, arrow},
        {kVK_UpArrow, NSUpArrowFunctionKey, arrow}, {kVK_DownArrow, NSDownArrowFunctionKey, arrow},
        {kVK_Home, NSHomeFunctionKey, fn}, {kVK_End, NSEndFunctionKey, fn},
        {kVK_PageUp, NSPageUpFunctionKey, fn}, {kVK_PageDown, NSPageDownFunctionKey, fn},
        {kVK_ForwardDelete, NSDeleteFunctionKey, fn}, {kVK_Delete, NSDeleteCharacter, 0},
        {kVK_F1, NSF1FunctionKey, fn}, {kVK_F2, NSF2FunctionKey, fn}, {kVK_F3, NSF3FunctionKey, fn},
        {kVK_F4, NSF4FunctionKey, fn}, {kVK_F5, NSF5FunctionKey, fn}, {kVK_F6, NSF6FunctionKey, fn},
        {kVK_F7, NSF7FunctionKey, fn}, {kVK_F8, NSF8FunctionKey, fn}, {kVK_F9, NSF9FunctionKey, fn},
        {kVK_F10, NSF10FunctionKey, fn}, {kVK_F11, NSF11FunctionKey, fn}, {kVK_F12, NSF12FunctionKey, fn},
    };
    for (const Key& key : keys) {
        if (key.keyCode != keyCode) continue;
        *flags |= key.flags;
        return key.character;
    }
    return 0;
}

@implementation MetalView (OSKeys)

- (BOOL)sendOSKeyForTests:(const std::string&)code modifiers:(uint32_t)modifiers down:(BOOL)down {
    const int keyCode = MagerieMacKeyCode(code);
    NSWindow* window = self.window;
    if (keyCode < 0 || !window) return NO;

    NSEventModifierFlags flags = 0;
    UInt32 carbon = 0;
    if (modifiers & magerie::Modifier::Shift) { flags |= NSEventModifierFlagShift; carbon |= shiftKey; }
    if (modifiers & magerie::Modifier::Ctrl)  { flags |= NSEventModifierFlagControl; carbon |= controlKey; }
    if (modifiers & magerie::Modifier::Alt)   { flags |= NSEventModifierFlagOption; carbon |= optionKey; }
    if (modifiers & magerie::Modifier::Meta)  { flags |= NSEventModifierFlagCommand; carbon |= cmdKey; }

    // characters: with every modifier held (Control+M is a carriage return);
    // charactersIgnoringModifiers: with Shift only, as AppKit defines it.
    NSString* characters = MagerieLayoutCharacters(keyCode, carbon);
    NSString* ignoring = MagerieLayoutCharacters(keyCode, carbon & shiftKey);
    if (const unichar c = MagerieKeyboardCharacter(keyCode, &flags)) {
        characters = ignoring = [NSString stringWithCharacters:&c length:1];
    }
    NSEvent* event = [NSEvent keyEventWithType:(down ? NSEventTypeKeyDown : NSEventTypeKeyUp)
                                      location:NSZeroPoint
                                 modifierFlags:flags
                                     timestamp:[[NSProcessInfo processInfo] systemUptime]
                                  windowNumber:window.windowNumber
                                       context:nil
                                    characters:characters
                   charactersIgnoringModifiers:ignoring
                                     isARepeat:NO
                                       keyCode:static_cast<unsigned short>(keyCode)];
    if (!event) return NO;

    // AppKit's own routing: the key window's key equivalents, the main menu's,
    // then the first responder's keyDown:. NSApp sends key events only to its
    // key window, which an app in the background has none of: there the same
    // order runs on this window directly, the menu's pass finding its targets
    // through this window (a background app's menu finds none).
    if (NSApp.keyWindow == window) {
        [NSApp sendEvent:event];
    } else if (!down || (![window performKeyEquivalent:event] && ![MetalView performMenuKeyEquivalentForTests:event window:window])) {
        [window sendEvent:event];
    }
    return YES;
}

+ (BOOL)setOSKeyLayoutForTests:(NSString*)layoutId {
    if (!layoutId) { s_layoutForTests = nil; return YES; }
    TISInputSourceRef source = MagerieCopyLayoutById(layoutId);
    if (!source) return NO;
    CFRelease(source);
    s_layoutForTests = [layoutId copy];
    return YES;
}

static uint32_t s_heldModifiersForTests = 0;

+ (uint32_t)heldModifiersForTests {
    return s_heldModifiersForTests;
}

+ (BOOL)sendOSFocusForTests:(BOOL)focused window:(NSWindow*)window held:(uint32_t)held {
    if (!window) return NO;
    if (focused) s_heldModifiersForTests = held;
    NSNotificationCenter* center = [NSNotificationCenter defaultCenter];
    // Cmd+Tab's order, away and back.
    if (focused) {
        [center postNotificationName:NSApplicationWillBecomeActiveNotification object:NSApp];
        [center postNotificationName:NSWindowDidBecomeKeyNotification object:window];
        [center postNotificationName:NSApplicationDidBecomeActiveNotification object:NSApp];
    } else {
        [center postNotificationName:NSApplicationWillResignActiveNotification object:NSApp];
        [center postNotificationName:NSWindowDidResignKeyNotification object:window];
        [center postNotificationName:NSApplicationDidResignActiveNotification object:NSApp];
    }
    return YES;
}

@end
