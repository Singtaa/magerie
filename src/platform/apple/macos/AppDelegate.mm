#import "platform/apple/macos/AppDelegate.h"
#import "platform/apple/macos/HeadlessHost.h"
#import "platform/apple/macos/MagerieDocument.h"
#include "runtime/TestConfig.h"

@implementation AppDelegate {
    HeadlessHost* _headless;   // --headless outside --test: the app with no window
}

- (void)applicationDidFinishLaunching:(NSNotification*)notification {
    const magerie::TestConfig& config = magerie::g_testConfig;
    if (config.HeadlessApp()) {
        NSString* path = config.openPath.empty() ? @"" : [NSString stringWithUTF8String:config.openPath.c_str()];
        _headless = [[HeadlessHost alloc] initWithDocumentPath:path ?: @""
                                                         width:config.viewportWidth
                                                        height:config.viewportHeight
                                                         scale:config.viewportScale];
        if (!_headless) [NSApp terminate:nil];
        return;   // never activated
    }

    // NSDocumentController handles creating the initial untitled document
    // (via applicationShouldOpenUntitledFile: returning YES).

    // When launched directly from Terminal (./run.sh), the binary starts
    // behind the launching app and the user has to click the Dock icon to
    // see the window. Force-activate so it pops to the front immediately.
    // No-op when launched from Finder/Dock since the app is already active.
    // Skip in test mode so ./test.sh doesn't pull focus from the user's editor,
    // and for --background (an agent's launch while someone types elsewhere).
    if (!magerie::g_testConfig.testMode && !magerie::g_testConfig.background) {
        if (@available(macOS 14.0, *)) {
            [NSApp activate];
        } else {
            [NSApp activateIgnoringOtherApps:YES];
        }
    }
}

- (void)applicationWillTerminate:(NSNotification*)notification {
    // NSDocumentController handles reviewing unsaved documents on quit.
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication*)sender {
    return NO;
}

// Open an untitled document on launch (shows start screen / empty graph).
// Headless: no window, so no NSDocument; HeadlessHost holds the board.
- (BOOL)applicationShouldOpenUntitledFile:(NSApplication*)sender {
    return magerie::g_testConfig.HeadlessApp() ? NO : YES;
}

// Re-open a window when the Dock icon is clicked and no windows are visible
- (BOOL)applicationShouldHandleReopen:(NSApplication*)sender hasVisibleWindows:(BOOL)hasVisibleWindows {
    if (magerie::g_testConfig.HeadlessApp()) return NO;
    if (!hasVisibleWindows) {
        [[NSDocumentController sharedDocumentController] newDocument:nil];
    }
    return YES;
}

// Dock menu — shown when right-clicking the app icon in the Dock
- (NSMenu*)applicationDockMenu:(NSApplication*)sender {
    NSMenu* dockMenu = [[NSMenu alloc] init];
    [dockMenu addItemWithTitle:@"New Window"
                        action:@selector(newDocument:)
                 keyEquivalent:@""];
    return dockMenu;
}

@end
