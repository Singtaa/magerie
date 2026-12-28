// AppleForeignWindowWatch - see the header:
// test and golden launches stood on a save sheet, bouncing in the Dock,
// until a timeout killed them. Under --test the dialog provider never shows
// a dialog, so any sheet, panel or app-modal window on a test's screen came
// from somewhere else (NSDocument, AppKit), and the test that caused it
// fails with its name instead.
#import <Cocoa/Cocoa.h>
#include <chrono>
#include <cstdio>
#include <utility>
#include "platform/apple/shared/AppleForeignWindowWatch.h"

namespace magerie {
namespace {

struct Watch {
    bool started = false;
    NSMutableSet<NSNumber*>* up = nil;   // the foreign windows up at the last scan
    std::vector<DialogProvider::ForeignWindow> found;
};

Watch& TheWatch() {
    static Watch watch;
    return watch;
}

double NowMs() {
    const auto now = std::chrono::system_clock::now().time_since_epoch();
    return static_cast<double>(std::chrono::duration_cast<std::chrono::milliseconds>(now).count());
}

void Record(NSWindow* window, const char* kind, NSString* message) {
    NSString* title = [NSString stringWithFormat:@"%s %@%@", kind, NSStringFromClass([window class]),
        window.title.length > 0 ? [NSString stringWithFormat:@" \"%@\"", window.title] : @""];
    const NSRect frame = window.frame;
    fprintf(stderr, "[native-window] %s, %dx%d: %s\n", title.UTF8String,
        (int)frame.size.width, (int)frame.size.height, message.UTF8String);
    TheWatch().found.push_back({ (long long)window.windowNumber, title.UTF8String, message.UTF8String, NowMs() });
}

void CollectText(NSView* view, NSMutableArray<NSString*>* out) {
    for (NSView* sub in view.subviews) {
        NSString* text = nil;
        if ([sub isKindOfClass:[NSTextField class]]) text = ((NSTextField*)sub).stringValue;
        else if ([sub isKindOfClass:[NSButton class]]) text = ((NSButton*)sub).title;
        if (text.length > 0) [out addObject:text];
        CollectText(sub, out);
    }
}

// The app's own windows (the board, the test window) and AppKit's furniture
// (the menu bar, menus, tooltips) are not dialogs.
bool Ignored(NSWindow* window) {
    static Class own = NSClassFromString(@"MagerieWindow");
    if (own && [window isKindOfClass:own]) return true;
    if (window.level >= NSMainMenuWindowLevel) return true;
    NSString* name = NSStringFromClass([window class]);
    return [name isEqualToString:@"NSToolTipPanel"] || [name hasPrefix:@"NSMenu"] || [name hasPrefix:@"NSStatusBar"];
}

NSButton* CancelButton(NSView* view) {
    for (NSView* sub in view.subviews) {
        if ([sub isKindOfClass:[NSButton class]]) {
            NSButton* button = (NSButton*)sub;
            if ([button.keyEquivalent isEqualToString:@"\e"] || [button.title isEqualToString:@"Cancel"]) return button;
        }
        if (NSButton* inner = CancelButton(sub)) return inner;
    }
    return nil;
}

void Scan() {
    Watch& watch = TheWatch();
    NSMutableSet<NSNumber*>* now = [NSMutableSet set];
    NSWindow* modal = NSApp.modalWindow;
    for (NSWindow* window in NSApp.windows) {
        // A sheet counts once it is attached, before its animation shows it.
        const bool attached = window.isSheet && window.sheetParent != nil;
        if ((!window.isVisible && !attached) || Ignored(window)) continue;
        NSNumber* key = @(window.windowNumber);
        [now addObject:key];
        if ([watch.up containsObject:key]) continue;
        const char* kind = window.isSheet ? "sheet"
            : window == modal ? "modal"
            : [window isKindOfClass:[NSPanel class]] ? "panel" : "window";
        NSMutableArray<NSString*>* text = [NSMutableArray array];
        CollectText(window.contentView, text);
        Record(window, kind, [text componentsJoinedByString:@" | "]);
        // A modal session holds the main thread: no test can answer it.
        if (window == modal) [NSApp abortModal];
    }
    watch.up = now;
}

} // namespace

void RecordSuppressedForeignWindow(NSWindow* window, const char* kind) {
    Record(window, kind, @"Presentation blocked by the windowless test harness");
}

void StartForeignWindowWatch() {
    Watch& watch = TheWatch();
    if (watch.started) return;
    watch.started = true;
    watch.up = [NSMutableSet set];
    // No timer (an idle board wakes for nothing, record-take.test's idle
    // take): each event a new window makes asks for a look in the next turn
    // of the main queue, which runs in a modal session's mode too. A sheet
    // being attached (close-prompt.test's #1122 case raises and closes it
    // in one turn), any window becoming visible, any becoming key.
    NSNotificationCenter* center = [NSNotificationCenter defaultCenter];
    for (NSNotificationName name in @[ NSWindowWillBeginSheetNotification, NSWindowDidChangeOcclusionStateNotification, NSWindowDidBecomeKeyNotification ]) {
        [center addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification*) {
            dispatch_async(dispatch_get_main_queue(), ^{ Scan(); });
        }];
    }
}

std::vector<DialogProvider::ForeignWindow> TakeForeignWindows() {
    Watch& watch = TheWatch();
    if (!watch.started) return {};
    Scan();   // what is up right now counts, whatever event it came with
    return std::exchange(watch.found, {});
}

void DismissForeignWindow(long long id) {
    NSWindow* window = [NSApp windowWithWindowNumber:(NSInteger)id];
    if (!window || !window.isVisible) return;
    if ([window isKindOfClass:[NSSavePanel class]]) { [(NSSavePanel*)window cancel:nil]; return; }
    if (NSButton* cancel = CancelButton(window.contentView)) { [cancel performClick:nil]; return; }
    if (window.sheetParent) { [window.sheetParent endSheet:window returnCode:NSModalResponseCancel]; return; }
    [window orderOut:nil];
}

} // namespace magerie
