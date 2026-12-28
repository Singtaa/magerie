#pragma once

#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#include <string>
#include "input/KeyboardEvent.h"

@class MagerieWindow;

@interface MetalView : NSView <NSDraggingDestination, NSTextInputClient>

@property (nonatomic, readonly) id<MTLDevice> device;
@property (nonatomic, readonly) CAMetalLayer* metalLayer;
@property (nonatomic, weak) MagerieWindow* parentWindow;
// Cursor that should be displayed when the pointer is inside this view.
// Mirrored into a cursor rect via -resetCursorRects so the OS picks it up
// immediately on -invalidateCursorRectsForView:, without waiting for the
// next mouseMoved: to retrigger AppKit's cursor management.
@property (nonatomic, strong, nullable) NSCursor* currentCursor;
// The press the shortcut handler declined in performKeyEquivalent:, which
// AppKit hands to the main menu, then to keyDown: (createKeyboardEvent marks
// it; keyDown: clears it).
@property (nonatomic, readonly, nullable) NSEvent* declinedKeyEquivalent;

- (void)setWindow:(MagerieWindow*)window;
- (void)stopDisplayLink;
// TEST ONLY (#899): magerie._sendNativeMessageForTests builds tablet events
// (MetalView.mm, "Test-only tablet events"). NO for any other message.
- (BOOL)sendTabletMessageForTests:(uint32_t)msg wParam:(uint64_t)wParam lParam:(int64_t)lParam;

@end

// An NSEvent as the app's KeyboardEvent (MetalView+KeyEvents.mm).
@interface MetalView (KeyEvents)
- (magerie::KeyboardEvent)createKeyboardEvent:(NSEvent*)event type:(magerie::KeyEventType)type;
@end

// TEST ONLY: the OS key path (MetalView+OSKeys.mm, docs/testing-api.md).
@interface MetalView (OSKeys)
// One key half built as the OS builds it from `code` (a KeyboardEvent.code)
// and routed by AppKit. NO for a code it has no key for.
- (BOOL)sendOSKeyForTests:(const std::string&)code modifiers:(uint32_t)modifiers down:(BOOL)down;
// What Cmd+Tab posts away (NO) or back (YES), app and window; `held` (Modifier
// bits) is what the OS reports held as the window comes back (#1097).
+ (BOOL)sendOSFocusForTests:(BOOL)focused window:(NSWindow*)window held:(uint32_t)held;
// The modifiers a test host's window reads as it becomes key: the last focus-in
// a test sent, never the real keyboard (#1097).
+ (uint32_t)heldModifiersForTests;
// The keyboard layout a test host's keys are typed on, by input source id
// (`com.apple.keylayout.US` when none is named, never the one selected at the
// Mac: #1112). nil names none. NO for an id with no layout data.
+ (BOOL)setOSKeyLayoutForTests:(NSString*)layoutId;
@end

// The menu bridge (MetalView+EditMenu.mm).
@interface MetalView (EditMenu)
// Every command type the menu bridge carries (its action table), sorted.
// Read by listNativeMenuCommands (#922 H9).
+ (NSArray<NSString*>*)menuCommandTypes;
// The main menu's item that sends `type` (a bridged command), or nil.
+ (NSMenuItem*)menuItemForCommand:(NSString*)type;
// What takes `item`'s action: its target, else the first responder in
// `window`'s chain that answers it, as AppKit finds it for a key window.
+ (id)menuTargetForItem:(NSMenuItem*)item window:(NSWindow*)window;
// TEST ONLY: the main menu's key-equivalent pass for `window`, as AppKit
// runs it for a key window: the item whose key `event` is, enabled through
// that window's chain, sends its action. YES when one did.
+ (BOOL)performMenuKeyEquivalentForTests:(NSEvent*)event window:(NSWindow*)window;
// The main menu's key-equivalent pass from performKeyEquivalent:. For a key
// window it is AppKit's own. A test host or a dev-UI app runs in the
// background with no key window, where AppKit's pass finds no target for a
// window's items (Close) and still answers YES: there the pass runs through
// `window` first (performMenuKeyEquivalentForTests), then AppKit's, at the
// same point in the order, so the OS key path meets the menu where a person's
// key does. YES when an item ran; the window may be closed by then (Close).
+ (BOOL)performMainMenuKeyEquivalent:(NSEvent*)event window:(NSWindow*)window;
// True when `event` is a bridged item's chord that goes to the keybindings
// rather than the menu: an Edit chord without a focused text field, Undo /
// Redo's always.
+ (BOOL)isKeybindingChord:(NSEvent*)event textFocused:(BOOL)textFocused;
// TEST ONLY: how many presses the keybindings passed on the item for `type`
// has refused (validateMenuItem:), this process.
+ (NSInteger)keyRefusalsForCommand:(NSString*)type;
@end
