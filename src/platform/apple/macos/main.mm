// GPL-3.0 (LICENSE) with added permissions: LICENSE-EXCEPTION.md
#import <Cocoa/Cocoa.h>
#include <string_view>
#include <unistd.h>
#import "platform/apple/macos/AppDelegate.h"
#include "runtime/TestConfig.h"
#include "os/Process.h"
#include "scripting/ScriptLoader.h"
#include "platform/apple/shared/AppleAppIdentity.h"
#include "platform/apple/shared/AppleClipboard.h"
#include "clipboard/ClipboardTestMode.h"
#include "platform/apple/shared/AppleWebpageRenderer.h"
#include "platform/apple/shared/AppleSpeechEngine.h"
#include "platform/apple/macos/AppleVoiceWindow.h"
#include "platform/apple/shared/AppleDialogProvider.h"
#include "platform/apple/shared/AppleForeignWindowWatch.h"
#include "platform/apple/shared/AppleFileSystem.h"
#include "platform/apple/shared/AppleVideoEngine.h"
#include "platform/apple/shared/PosixPty.h"
#include "platform/apple/shared/CoreMLRuntime.h"
#include "runtime/PlatformServices.h"
#include "updater/Updater.h"
#if MAGERIE_SPARKLE
#include "platform/apple/shared/AppleUpdater.h"
#endif

#if MAGERIE_SPARKLE
#import <Sparkle/Sparkle.h>
#endif

// Global to store exit code for test mode
static int g_testExitCode = 0;

// A test or background launch never asks for the Dock's attention (such
// launches bounced in the Dock): AppKit bounces the icon of an inactive app
// that shows a sheet or an alert, and no person launched this one to be
// called back to it. A person's launch is unchanged (super).
@interface MagerieApplication : NSApplication
@end

@implementation MagerieApplication
- (NSModalResponse)runModalForWindow:(NSWindow*)window {
    if (!magerie::g_testConfig.WindowlessMacTest()) return [super runModalForWindow:window];
    magerie::RecordSuppressedForeignWindow(window, "modal");
    return NSModalResponseCancel;
}

- (NSInteger)requestUserAttention:(NSRequestUserAttentionType)requestType {
    if (!magerie::MayRequestAttention()) {
        fprintf(stderr, "[attention] declined a %s request (test or background launch)\n",
            requestType == NSCriticalRequest ? "critical" : "informational");
        return 0;
    }
    return [super requestUserAttention:requestType];
}
@end

// Document controller that swallows document opens in test mode. State
// restoration (reopening the user's last documents), bare argv, and Apple Events
// all funnel through NSDocumentController; in --test mode a stale/missing URL
// otherwise triggers NSDocumentController's own blocking "could not be opened"
// NSAlert, which hangs the headless run. A headless app (--headless outside
// --test, HeadlessHost.h) swallows them too: it has no window to open one in,
// and it opens its one document in place (open_document). Otherwise
// unchanged (super).
@interface MagerieDocumentController : NSDocumentController
@end
@implementation MagerieDocumentController
- (void)openDocumentWithContentsOfURL:(NSURL*)url
                              display:(BOOL)displayDocument
                    completionHandler:(void (^)(NSDocument*, BOOL, NSError*))completionHandler {
    if (magerie::g_testConfig.testMode || magerie::g_testConfig.HeadlessApp()) {
        fprintf(stderr, "[test-mode] ignoring open-document request: %s\n",
                url.path.UTF8String ? url.path.UTF8String : "");
        if (completionHandler) completionHandler(nil, NO, nil);
        return;
    }
    [super openDocumentWithContentsOfURL:url display:displayDocument completionHandler:completionHandler];
}
- (void)reopenDocumentForURL:(NSURL*)url
           withContentsOfURL:(NSURL*)contentsURL
                     display:(BOOL)displayDocument
           completionHandler:(void (^)(NSDocument*, BOOL, NSError*))completionHandler {
    if (magerie::g_testConfig.testMode || magerie::g_testConfig.HeadlessApp()) {
        fprintf(stderr, "[test-mode] ignoring reopen (state-restore) request: %s\n",
                url.path.UTF8String ? url.path.UTF8String : "");
        if (completionHandler) completionHandler(nil, NO, nil);
        return;
    }
    [super reopenDocumentForURL:url withContentsOfURL:contentsURL display:displayDocument completionHandler:completionHandler];
}
@end

int main(int argc, const char* argv[]) {
    @autoreleasepool {
        // Parse CLI arguments for test mode
        magerie::g_testConfig = magerie::TestConfig::Parse(argc, argv);
        const char* nativeSheets = std::getenv("MAGERIE_TEST_NATIVE_SHEETS");
        if (magerie::g_testConfig.testMode && nativeSheets && std::string_view(nativeSheets) == "1") {
            if (magerie::g_testConfig.headless) {
                std::fprintf(stderr, "Magerie: MAGERIE_TEST_NATIVE_SHEETS=1 requires the unattended screen slot, without --headless\n");
                return 2;
            }
            magerie::g_testConfig.macNativeSheetTests = true;
        }
        // This platform has a headless host: --headless outside --test runs
        // the app with no window (HeadlessHost.h).
        magerie::g_testConfig.headlessHost = magerie::g_testConfig.headless && !magerie::g_testConfig.testMode;
        // A background export's child only ever runs headless: never as a
        // person's windowed instance (their data, a window, an agent server).
        if (magerie::g_testConfig.StrayExportJob()) {
            std::fprintf(stderr, "Magerie: --export-job runs only headless, and not under --test\n");
            return 2;
        }
        // A headless app held by its parent's pipe, with no pipe (run by hand
        // from a shell): no parent could end it. Refused before anything
        // starts: no host, no App, no agent server, no runtime file (#1286).
        if (magerie::g_testConfig.WatchesParent() && !magerie::os::StdinIsPipe()) {
            std::fprintf(stderr, "Magerie: %s runs only with its launcher's pipe on stdin\n",
                         magerie::g_testConfig.ExportWorker() ? "--export-job" : "--parent-pipe");
            return 2;
        }

        // A headless app or an agent's window outlives the shell that started
        // it (`magerie start [--window]` from an agent's one-shot shell): its
        // own session, so the shell's exit or hangup never reaches it. Fails
        // harmlessly when already a session or group leader.
        if (magerie::g_testConfig.HeadlessApp() || magerie::g_testConfig.AgentWindow()) setsid();

        if (magerie::g_testConfig.testMode) {
            NSLog(@"Test mode: %s", magerie::g_testConfig.testPath.c_str());
            // If a specific test bundle path was provided, use it
            if (!magerie::g_testConfig.testPath.empty()) {
                magerie::ScriptLoader::SetScriptPath(magerie::g_testConfig.testPath);
            }
            if (magerie::g_testConfig.headless) {
                NSLog(@"Headless mode enabled");
            }

            // Set up exit callback for test mode.
            // Use [NSApp stop:] instead of [NSApp terminate:] to avoid the
            // NSDocumentController unsaved-document review, which blocks
            // waiting for user interaction and hangs the test runner.
            magerie::g_testConfig.exitCallback = [](int code) {
                g_testExitCode = code;
                dispatch_async(dispatch_get_main_queue(), ^{
                    [[NSApplication sharedApplication] stop:nil];
                    // Post a dummy event so the run loop wakes up and exits
                    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                                        location:NSZeroPoint
                                                   modifierFlags:0
                                                       timestamp:0
                                                    windowNumber:0
                                                         context:nil
                                                         subtype:0
                                                           data1:0
                                                           data2:0]
                             atStart:YES];
                });
            };
        }

        // The first use makes NSApp, of this class (no NSPrincipalClass).
        NSApplication* app = [MagerieApplication sharedApplication];
        // Headless apps and tests cannot activate or take focus. Tests keep
        // their AppKit window and Metal layer without ordering it onscreen.
        const bool nonactivating = magerie::g_testConfig.HeadlessApp() || magerie::g_testConfig.WindowlessMacTest();
        app.activationPolicy = nonactivating ? NSApplicationActivationPolicyProhibited
                                             : NSApplicationActivationPolicyRegular;

        // Install our document controller BEFORE any window/restoration work so it
        // is the shared instance (NSDocumentController adopts the first one created).
        // In test mode it swallows document opens (see the subclass above).
        (void)[[MagerieDocumentController alloc] init];

        // Create menu bar
        NSMenu* menuBar = [[NSMenu alloc] init];

        // App Menu
        NSMenuItem* appMenuItem = [[NSMenuItem alloc] init];
        [menuBar addItem:appMenuItem];

        NSMenu* appMenu = [[NSMenu alloc] init];
        // The app's own About dialog, not the system panel: Check for Updates
        // is a button there and nowhere else, so updates live in one place.
        // Target nil: the key window's MetalView takes it, as it does the
        // File items.
        [appMenu addItemWithTitle:[NSString stringWithFormat:@"About %@", magerie::AppDisplayName()]
                           action:@selector(magerieShowAbout:)
                    keyEquivalent:@""];
        [appMenu addItem:[NSMenuItem separatorItem]];
        // Settings > Integrations > Claude Code's switch, from the menu: the
        // app commands of the same ids (js/src/app/AgentConnect.tsx). A
        // Connect also links the `magerie` command on PATH when none is there
        // (os/CommandInstall.h; it was once an item of its own).
        [appMenu addItemWithTitle:@"Connect Claude Code to Magerie"
                           action:@selector(magerieConnectClaudeCode:)
                    keyEquivalent:@""];
        [appMenu addItemWithTitle:@"Disconnect Claude Code from Magerie"
                           action:@selector(magerieDisconnectClaudeCode:)
                    keyEquivalent:@""];
        // Codex: one [mcp_servers.magerie] table in ~/.codex/config.toml.
        [appMenu addItemWithTitle:@"Connect Codex to Magerie"
                           action:@selector(magerieConnectCodex:)
                    keyEquivalent:@""];
        [appMenu addItemWithTitle:@"Disconnect Codex from Magerie"
                           action:@selector(magerieDisconnectCodex:)
                    keyEquivalent:@""];
        [appMenu addItem:[NSMenuItem separatorItem]];

        [appMenu addItemWithTitle:[NSString stringWithFormat:@"Quit %@", magerie::AppDisplayName()]
                           action:@selector(terminate:)
                    keyEquivalent:@"q"];
        appMenuItem.submenu = appMenu;

        // File Menu
        NSMenuItem* fileMenuItem = [[NSMenuItem alloc] init];
        [menuBar addItem:fileMenuItem];

        NSMenu* fileMenu = [[NSMenu alloc] initWithTitle:@"File"];
        // New loads a fresh document into the CURRENT window (in-place, with the
        // unsaved-changes prompt) via the JS handler. New Window (below) is the
        // explicit way to spawn another window.
        [fileMenu addItemWithTitle:@"New"
                            action:@selector(magerieNewDocument:)
                     keyEquivalent:@"n"];
        {
            // New Window keeps NSDocumentController's behavior: a fresh untitled
            // document in a NEW window (non-destructive to the current one).
            NSMenuItem* newWindow = [[NSMenuItem alloc] initWithTitle:@"New Window"
                                                               action:@selector(newDocument:)
                                                        keyEquivalent:@"n"];
            newWindow.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
            [fileMenu addItem:newWindow];
        }
        // Open routes to the JS in-place open (loads into the CURRENT window),
        // not NSDocumentController's openDocument: which spawns a new window.
        // See MetalView -magerieOpenDocument:.
        [fileMenu addItemWithTitle:@"Open…"
                            action:@selector(magerieOpenDocument:)
                     keyEquivalent:@"o"];

        // Open Recent submenu. NOT NSDocumentController-managed: that opens each
        // recent in a NEW window and its list goes stale now that Open is JS-
        // routed. Instead the JS layer pushes its recents via
        // magerie.setRecentDocuments() and the App's recents callback (see
        // MagerieWindowController) rebuilds this submenu so items open in place.
        // Starts with a disabled placeholder until the first push.
        NSMenuItem* recentMenuItem = [[NSMenuItem alloc] initWithTitle:@"Open Recent"
                                                                action:nil
                                                         keyEquivalent:@""];
        NSMenu* recentMenu = [[NSMenu alloc] initWithTitle:@"Open Recent"];
        NSMenuItem* recentPlaceholder = [[NSMenuItem alloc] initWithTitle:@"No Recent Documents"
                                                                   action:nil
                                                            keyEquivalent:@""];
        [recentPlaceholder setEnabled:NO];
        [recentMenu addItem:recentPlaceholder];
        recentMenuItem.submenu = recentMenu;
        [fileMenu addItem:recentMenuItem];

        [fileMenu addItem:[NSMenuItem separatorItem]];

        [fileMenu addItemWithTitle:@"Save"
                            action:@selector(saveDocument:)
                     keyEquivalent:@"s"];
        {
            NSMenuItem* saveAs = [[NSMenuItem alloc] initWithTitle:@"Save As…"
                                                            action:@selector(saveDocumentAs:)
                                                     keyEquivalent:@"s"];
            saveAs.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
            [fileMenu addItem:saveAs];
        }
        [fileMenu addItemWithTitle:@"Revert to Saved"
                            action:@selector(revertDocumentToSaved:)
                     keyEquivalent:@""];
        [fileMenu addItem:[NSMenuItem separatorItem]];
        [fileMenu addItemWithTitle:@"Close"
                            action:@selector(performClose:)
                     keyEquivalent:@"w"];
        fileMenuItem.submenu = fileMenu;

        // Edit Menu
        NSMenuItem* editMenuItem = [[NSMenuItem alloc] init];
        [menuBar addItem:editMenuItem];

        NSMenu* editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
        // Undo / Redo run the app's one history (MetalView+EditMenu.mm,
        // graph.undo / graph.redo) and enable with it. Their chords are the
        // keybindings': performKeyEquivalent: hands them to JS before the menu,
        // and the items refuse their own key, so these only label it (JS pushes
        // a remap through magerie.setMenuCommandShortcut).
        [editMenu addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
        {
            NSMenuItem* redo = [[NSMenuItem alloc] initWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"z"];
            redo.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
            [editMenu addItem:redo];
        }
        [editMenu addItem:[NSMenuItem separatorItem]];
        [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
        [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
        [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
        [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
        editMenuItem.submenu = editMenu;

        // Window Menu
        NSMenuItem* windowMenuItem = [[NSMenuItem alloc] init];
        [menuBar addItem:windowMenuItem];

        NSMenu* windowMenu = [[NSMenu alloc] initWithTitle:@"Window"];
        [windowMenu addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
        [windowMenu addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
        [windowMenu addItem:[NSMenuItem separatorItem]];
        [windowMenu addItemWithTitle:@"Bring All to Front" action:@selector(arrangeInFront:) keyEquivalent:@""];
        windowMenuItem.submenu = windowMenu;
        [app setWindowsMenu:windowMenu];

        app.mainMenu = menuBar;

        // The process's platform services (#926 A13), before the delegate and
        // any window, App or session. Allocated here and never deleted, so
        // they outlive every App, static destructor and atexit handler
        // (runtime/PlatformServices.h). Sparkle asks the feed-URL delegate
        // while AppleUpdater is built, before the install below: that is the
        // one HasPlatform() caller (updater/FeedToken.cpp).
        {
            magerie::PlatformServices services;
            services.fileSystem = new magerie::AppleFileSystem();
            services.dialogs = magerie::MakeAppleDialogProvider().release();
            services.inference = magerie::MakeCoreMLInferenceRuntime().release();
            // Under --test the clipboard is process-local (#590): the pasteboard is
            // machine-global, so parallel shards would clobber each other
            // (clipboard_testmode::Enabled has the one opt-out).
            services.clipboard = magerie::clipboard_testmode::Enabled() ? magerie::MakeTestModeClipboard().release()
                                                                : new magerie::AppleClipboard();
            services.webpage = new magerie::AppleWebpageRenderer();
            services.speech = magerie::MakeAppleSpeechEngine().release();
            services.voiceWindow = magerie::MakeAppleVoiceWindow().release();
            services.createVideoEngine = &magerie::MakeAppleVideoEngine;
            services.createTerminalEngine = &magerie::MakePosixTerminalEngine;
            // HeadlessHost boots --export-job; AppleVideoFileWriter writes.
            services.headlessExport = true;
#if MAGERIE_SPARKLE
            // A headless app never updates: it is an agent's (or a background
            // export's), and the windowed app updates the install they share
            // (docs/design/headless.md).
            if (magerie::g_testConfig.HeadlessApp()) services.updater = magerie::MakeNullUpdater().release();
            else services.updater = new magerie::AppleUpdater();
#else
            services.updater = magerie::MakeNullUpdater().release();  // Steam and dev builds: nothing updates
#endif
            magerie::InstallPlatformServices(services);
        }

        // Set delegate
        AppDelegate* delegate = [[AppDelegate alloc] init];
        app.delegate = delegate;

        // A --test run (the suite, a bench, a demo take) is timed, and so is a
        // --background run (golden-path, a dev-ui drive: MAGERIE_BACKGROUND),
        // which is never frontmost by design. Either holds a
        // user-initiated, latency-critical activity for its whole run: no
        // App Nap and no background QoS while its window is not frontmost, is
        // occluded or the screen is locked. Takes read ps pri 4 at a pri 31
        // parent without it (#708), and App Nap dropped a backgrounded bench
        // to pri 4 within a minute, doubling its timings (#820). Idle system
        // sleep stays allowed; a run never keeps the Mac awake. The reason
        // tells a take, a suite and a background run apart in
        // `pmset -g assertions`.
        id runActivity = nil;
        if (magerie::g_testConfig.testMode || magerie::g_testConfig.background || magerie::g_testConfig.HeadlessApp()) {
            const char* record = getenv("MAGERIE_RECORD");
            const bool take = magerie::g_testConfig.testMode && record && strcmp(record, "1") == 0;
            const char* kind = take ? "take" : magerie::g_testConfig.testMode ? "test"
                             : magerie::g_testConfig.HeadlessApp() ? "headless" : "background";
            runActivity = [[NSProcessInfo processInfo]
                beginActivityWithOptions:(NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical)
                                  reason:(take ? @"Magerie demo take"
                                          : magerie::g_testConfig.testMode ? @"Magerie test run"
                                          : magerie::g_testConfig.HeadlessApp() ? @"Magerie headless run" : @"Magerie background run")];
            fprintf(stderr, "[%s] activity held: user-initiated, latency-critical\n", kind);
        }

        // Run. Activation is handled by AppDelegate's
        // applicationDidFinishLaunching: (after the first window exists).
        [app run];
        if (runActivity) [[NSProcessInfo processInfo] endActivity:runActivity];
    }

    // Return test exit code if in test mode
    if (magerie::g_testConfig.testMode) {
        return g_testExitCode;
    }
    return 0;
}
