// The menu bridge, a MetalView category: the native File and Edit items
// carried to the app's JS commands, and the Edit chords' check that
// performKeyEquivalent: (MetalView.mm, the key path) asks.

#import "platform/apple/macos/MetalView.h"
#import "platform/apple/macos/Window.h"
#include "app/App.h"
#include "runtime/TestConfig.h"
#include "input/KeyboardEvent.h"
#include "scripting/bindings/ElementBindings.h"

@implementation MetalView (EditMenu)

// Key equivalents

static BOOL MagerieIsEditAction(SEL a) {
    return a == @selector(cut:) || a == @selector(copy:) || a == @selector(paste:) || a == @selector(selectAll:);
}

static BOOL MagerieIsHistoryAction(SEL a) {
    return a == @selector(undo:) || a == @selector(redo:);
}

// True when `event` is the item's own key equivalent.
static BOOL MagerieIsItemKey(NSMenuItem* item, NSEvent* event) {
    const NSEventModifierFlags chordMask = NSEventModifierFlagCommand | NSEventModifierFlagShift | NSEventModifierFlagOption | NSEventModifierFlagControl;
    return item.keyEquivalent.length > 0
        && [item.keyEquivalent isEqualToString:event.charactersIgnoringModifiers.lowercaseString]
        && (event.modifierFlags & chordMask) == (item.keyEquivalentModifierMask & chordMask);
}

// True when `event` is the key equivalent of one of the menu's items whose
// action `wanted` takes, read from the menu itself.
static BOOL MagerieIsKeyEquivalentOf(NSMenu* menu, NSEvent* event, BOOL (*wanted)(SEL)) {
    for (NSMenuItem* item in menu.itemArray) {
        if (item.submenu && MagerieIsKeyEquivalentOf(item.submenu, event, wanted)) return YES;
        if (wanted(item.action) && MagerieIsItemKey(item, event)) return YES;
    }
    return NO;
}

+ (BOOL)isEditKeyEquivalent:(NSEvent*)event {
    return MagerieIsKeyEquivalentOf([NSApp mainMenu], event, MagerieIsEditAction);
}

// The Edit items' chords (Cmd+A / C / V / X) go to the keybindings when no
// text field has focus, so a remap, a context or an open dialog decides, as
// on Windows; a text field keeps the menu's text editing. Undo / Redo's
// (Cmd+Z, Cmd+Shift+Z, a remap) always do, a text field's included: there
// they pass the press on to the field's own undo. A click on an item still
// runs it.
+ (BOOL)isKeybindingChord:(NSEvent*)event textFocused:(BOOL)textFocused {
    return (!textFocused && [MetalView isEditKeyEquivalent:event])
        || MagerieIsKeyEquivalentOf([NSApp mainMenu], event, MagerieIsHistoryAction);
}

// Edit menu (routes the native macOS Edit menu to JS graph commands)

// Every menu action the bridge carries to JS, by the selector its item sends
// (main.mm, MagerieWindowController's Open Recent): one table, which the action
// methods below dispatch from (by their own _cmd) and listNativeMenuCommands
// reads (#922 H9), so the list and the dispatch cannot drift.
static NSDictionary<NSString*, NSString*>* MagerieMenuCommandTable() {
    static NSDictionary<NSString*, NSString*>* table;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        table = @{
            NSStringFromSelector(@selector(magerieNewDocument:)):  @"app.newDocument",
            NSStringFromSelector(@selector(magerieOpenDocument:)): @"app.openDocument",
            NSStringFromSelector(@selector(magerieShowAbout:)):    @"app.about",
            NSStringFromSelector(@selector(magerieConnectClaudeCode:)):    @"app.connectClaudeCode",
            NSStringFromSelector(@selector(magerieDisconnectClaudeCode:)): @"app.disconnectClaudeCode",
            NSStringFromSelector(@selector(magerieConnectCodex:)):         @"app.connectCodex",
            NSStringFromSelector(@selector(magerieDisconnectCodex:)):      @"app.disconnectCodex",
            NSStringFromSelector(@selector(magerieOpenRecent:)):   @"app.openRecent",
            NSStringFromSelector(@selector(magerieClearRecent:)):  @"app.clearRecent",
            NSStringFromSelector(@selector(undo:)):                @"graph.undo",
            NSStringFromSelector(@selector(redo:)):                @"graph.redo",
            NSStringFromSelector(@selector(cut:)):                 @"graph.cut",
            NSStringFromSelector(@selector(copy:)):                @"graph.copy",
            NSStringFromSelector(@selector(paste:)):               @"graph.paste",
            NSStringFromSelector(@selector(selectAll:)):           @"graph.selectAll",
        };
    });
    return table;
}

static NSString* MagerieMenuCommand(SEL action) {
    return MagerieMenuCommandTable()[NSStringFromSelector(action)];
}

// The Edit items' graph commands, which the JS validator enables; nil for the
// app's own File items (always enabled) and anything not bridged.
static NSString* MagerieCommandTypeForAction(SEL action) {
    NSString* type = MagerieMenuCommand(action);
    return [type hasPrefix:@"graph."] ? type : nil;
}

+ (NSArray<NSString*>*)menuCommandTypes {
    return [MagerieMenuCommandTable().allValues sortedArrayUsingSelector:@selector(compare:)];
}

static NSMenuItem* MagerieFindMenuItem(NSMenu* menu, NSString* type) {
    for (NSMenuItem* item in menu.itemArray) {
        if (item.submenu) {
            NSMenuItem* found = MagerieFindMenuItem(item.submenu, type);
            if (found) return found;
        } else if (item.action && [MagerieMenuCommand(item.action) isEqualToString:type]) {
            return item;
        }
    }
    return nil;
}

+ (NSMenuItem*)menuItemForCommand:(NSString*)type {
    return MagerieFindMenuItem([NSApp mainMenu], type);
}

+ (id)menuTargetForItem:(NSMenuItem*)item window:(NSWindow*)window {
    id target = item.target;
    for (NSResponder* r = window.firstResponder ?: window; !target && r; r = r.nextResponder) {
        if ([r respondsToSelector:item.action]) target = r;
    }
    return target;
}

static NSMenuItem* MagerieItemForKey(NSMenu* menu, NSEvent* event) {
    for (NSMenuItem* item in menu.itemArray) {
        if (item.submenu) {
            NSMenuItem* found = MagerieItemForKey(item.submenu, event);
            if (found) return found;
        } else if (item.action && MagerieIsItemKey(item, event)) {
            return item;
        }
    }
    return nil;
}

+ (BOOL)performMenuKeyEquivalentForTests:(NSEvent*)event window:(NSWindow*)window {
    NSMenuItem* item = MagerieItemForKey([NSApp mainMenu], event);
    id target = item ? [MetalView menuTargetForItem:item window:window] : nil;
    if (!target || ([target respondsToSelector:@selector(validateMenuItem:)] && ![target validateMenuItem:item])) return NO;
    [NSApp sendAction:item.action to:target from:item];
    return YES;
}

+ (BOOL)performMainMenuKeyEquivalent:(NSEvent*)event window:(NSWindow*)window {
    // Ours first: in the background AppKit's pass answers YES for Close and
    // runs nothing (its nil-targeted action finds no key or main window).
    if (NSApp.keyWindow != window && (magerie::g_testConfig.testMode || magerie::g_testConfig.devUI)
        && [MetalView performMenuKeyEquivalentForTests:event window:window]) {
        return YES;
    }
    return [[NSApp mainMenu] performKeyEquivalent:event];
}

- (void)dispatchMagerieCommand:(NSString*)type arg:(NSString*)arg {
    // Defer to the next run loop. A command may open a modal/sheet (the Open
    // panel) or run a confirm dialog, which AppKit will NOT present if invoked
    // synchronously from inside the menu / key-equivalent dispatch we're in
    // right now. The one-tick delay is imperceptible for the others (copy,
    // undo, new). Without this, Cmd+O silently does nothing.
    MagerieWindow* window = self.parentWindow;
    NSString* argCopy = arg ?: @"";
    dispatch_async(dispatch_get_main_queue(), ^{
        magerie::App* app = [window getApp];
        if (!app) return;
        magerie::ElementBindings::DispatchMenuCommand(app, type.UTF8String, argCopy.UTF8String);
        app->SetDirty();
    });
}

- (void)dispatchMagerieCommand:(NSString*)type {
    [self dispatchMagerieCommand:type arg:@""];
}

// File > Open (and its Cmd+O equivalent). Routes to the JS app.openDocument
// command, which shows the open panel and loads the .mage into the CURRENT
// window (in-place, with unsaved-changes handling) — matching the in-app menu,
// instead of NSDocumentController spawning a new window.
- (void)magerieOpenDocument:(id)sender {
    [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}

// File > New (Cmd+N). Loads a fresh document into the CURRENT window in place
// (with unsaved-changes handling), via the JS app.newDocument command, instead
// of NSDocumentController spawning a new window (that's File > New Window).
- (void)magerieNewDocument:(id)sender {
    [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}

// Magerie > About Magerie: the JS app's About dialog, where Check for Updates
// lives (app.about is routed by routeMenuCommand, not a registered command).
- (void)magerieShowAbout:(id)sender {
    [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}

// Magerie > Connect / Disconnect Claude Code: the JS app turns the
// Settings > Integrations switch on or off and shows what changed
// (AgentConnect).
- (void)magerieConnectClaudeCode:(id)sender {
    [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}

- (void)magerieDisconnectClaudeCode:(id)sender {
    [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}

// Magerie > Connect / Disconnect Codex: the same, for Settings > Integrations
// > Register with Codex (Codex's config.toml).
- (void)magerieConnectCodex:(id)sender {
    [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}

- (void)magerieDisconnectCodex:(id)sender {
    [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}

// File > Open Recent > <path>. The item carries its path in representedObject;
// open it in place via the JS app.openRecent command (dirty-gated).
- (void)magerieOpenRecent:(NSMenuItem*)sender {
    NSString* path = [sender isKindOfClass:[NSMenuItem class]]
        ? (NSString*)sender.representedObject : nil;
    if (path.length > 0) [self dispatchMagerieCommand:MagerieMenuCommand(_cmd) arg:path];
}

// File > Open Recent > Clear Menu. Clears the app's recents list (JS), which
// then pushes the emptied list back and the submenu rebuilds.
- (void)magerieClearRecent:(id)sender {
    [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}

// Send a synthesized Cmd+<key> to the focused text element so the existing
// in-element editing path runs (native selection + the JS clipboard handler in
// TextInput). Used when an Edit-menu clipboard item fires while a text field is
// focused — Magerie text inputs are custom elements, not native NSText, so the
// menu can't act on them via the standard responder copy:/paste:.
- (void)sendTextEditKey:(const char*)key code:(const char*)code {
    magerie::App* app = [self.parentWindow getApp];
    if (!app) return;
    magerie::Element* focused = app->GetFocusedElement();
    if (!focused) return;
    magerie::KeyboardEvent ev;
    ev.type = magerie::KeyEventType::Down;
    ev.key = key;
    ev.code = code;
    ev.modifiers = magerie::Modifier::Meta;
    focused->DispatchKeyboardEvent(ev);
    app->SetDirty();
}

// Cut/Copy/Paste/Select All act on the focused text element when one is editing
// (so they work on selected text), otherwise on the graph.
- (void)cut:(id)sender {
    magerie::App* app = [self.parentWindow getApp];
    if (app && app->IsTextInputFocused()) [self sendTextEditKey:"x" code:"KeyX"];
    else [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}
- (void)copy:(id)sender {
    magerie::App* app = [self.parentWindow getApp];
    if (app && app->IsTextInputFocused()) [self sendTextEditKey:"c" code:"KeyC"];
    else [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}
- (void)paste:(id)sender {
    magerie::App* app = [self.parentWindow getApp];
    if (app && app->IsTextInputFocused()) [self sendTextEditKey:"v" code:"KeyV"];
    else [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}
- (void)selectAll:(id)sender {
    magerie::App* app = [self.parentWindow getApp];
    if (app && app->IsTextInputFocused()) [self sendTextEditKey:"a" code:"KeyA"];
    else [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)];
}
// Undo/Redo always go through the app's unified history (ActionLog).
- (void)undo:(id)sender { [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)]; }
- (void)redo:(id)sender { [self dispatchMagerieCommand:MagerieMenuCommand(_cmd)]; }

// Enable/disable the bridged Edit-menu items. While a text element is focused,
// Cut/Copy require a selection and Paste/Select All are always available;
// otherwise (and for Undo/Redo) the mapped graph command's enabled state.
static NSMutableDictionary<NSString*, NSNumber*>* MagerieKeyRefusals() {
    static NSMutableDictionary<NSString*, NSNumber*>* refusals;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ refusals = [NSMutableDictionary dictionary]; });
    return refusals;
}

+ (NSInteger)keyRefusalsForCommand:(NSString*)type {
    return MagerieKeyRefusals()[type].integerValue;
}

- (BOOL)validateMenuItem:(NSMenuItem*)menuItem {
    SEL action = menuItem.action;
    // A press the keybindings passed on (a text field's own Cmd+Z, an open
    // dialog) reaches the main menu next: an Edit or history item refuses its
    // own key there, so only a click on it runs it.
    NSEvent* declined = self.declinedKeyEquivalent;
    if (declined && (MagerieIsHistoryAction(action) || MagerieIsEditAction(action)) && MagerieIsItemKey(menuItem, declined)) {
        // One count per press: on AppKit's own route (this window key) one
        // press validates its item twice (#1051).
        static __weak NSEvent* counted = nil;
        if (declined != counted) {
            counted = declined;
            NSString* type = MagerieMenuCommand(action);
            MagerieKeyRefusals()[type] = @([MetalView keyRefusalsForCommand:type] + 1);
        }
        return NO;
    }
    NSString* cmd = MagerieCommandTypeForAction(action);
    if (!cmd) {
        // Our custom File actions (magerieOpenDocument:/magerieNewDocument:/…)
        // are always enabled. [super validateMenuItem:] returns NO for them,
        // which silently DISABLES the item so the key equivalent never fires
        // (this is why Cmd+O did nothing). Anything we don't implement defers
        // to the responder chain as before.
        if ([self respondsToSelector:action]) return YES;
        return [super validateMenuItem:menuItem];
    }

    magerie::App* app = [self.parentWindow getApp];
    if (!app) return NO;

    if (app->IsTextInputFocused() &&
        (action == @selector(cut:) || action == @selector(copy:) ||
         action == @selector(paste:) || action == @selector(selectAll:))) {
        if (action == @selector(cut:) || action == @selector(copy:)) {
            magerie::Element* focused = app->GetFocusedElement();
            return focused && focused->HasTextSelection();
        }
        return YES;  // paste / select all
    }

    return magerie::ElementBindings::IsMenuCommandEnabled(app, cmd.UTF8String);
}

@end
