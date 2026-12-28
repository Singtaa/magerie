#import "platform/apple/macos/MagerieWindowController.h"
#include "runtime/TestConfig.h"
#import "platform/apple/macos/MagerieDocument.h"
#import "platform/apple/macos/MetalView.h"
#import "platform/apple/macos/Window.h"
#include "app/App.h"
#include <cmath>
#include <memory>
#include <optional>

// Counter for unique window identifiers (frame autosave names)
static NSUInteger s_windowCounter = 0;

// Find the "Open Recent" submenu in the app menu bar. The File menu *item*
// carries an empty title (its submenu is titled "File"), so we can't look it up
// by item title — iterate the top-level submenus and find the one containing an
// "Open Recent" item.
static NSMenu* MagerieFindOpenRecentMenu() {
    for (NSMenuItem* top in [NSApp mainMenu].itemArray) {
        NSMenuItem* recent = [top.submenu itemWithTitle:@"Open Recent"];
        if (recent.submenu) return recent.submenu;
    }
    return nil;
}

// The save prompt's button for `answer` (#711), in NSDocument's alert (a
// titled document's): Save is the sheet's default button (it carries no key
// equivalent; Return reaches it through the window), Cancel the one Escape
// presses, Don't Save the third. Found by role, not by title or letter, so a
// localized alert answers the same (by a run, 2 Nov: Save had no key
// equivalent and Don't Save was Cmd+D, so "neither Return nor Escape"
// pressed Save). Unless the sheet holds exactly those three, nil: a guess
// could press Save for a Don't Save.
static void CollectPushButtons(NSView* view, NSMutableArray<NSButton*>* into) {
    if ([view isKindOfClass:[NSButton class]]) {
        NSButton* button = (NSButton*)view;
        if (button.bezelStyle == NSBezelStylePush && !button.isHidden) [into addObject:button];
    }
    for (NSView* child in view.subviews) CollectPushButtons(child, into);
}

// What an attached sheet says: its labels' text and its buttons' titles, in
// view order. The OS window capture shows only the dimmed window, and
// ui tree sees no AppKit view, so this is how a run learns which sheet is up
// (#1127).
static void CollectSheetText(NSView* view, NSMutableArray<NSString*>* into) {
    if ([view isKindOfClass:[NSTextField class]] && !view.isHidden) {
        NSString* text = ((NSTextField*)view).stringValue;
        if (text.length) [into addObject:text];
    } else if ([view isKindOfClass:[NSButton class]] && !view.isHidden) {
        NSString* title = ((NSButton*)view).title;
        if (title.length) [into addObject:[NSString stringWithFormat:@"[%@]", title]];
    }
    for (NSView* child in view.subviews) CollectSheetText(child, into);
}

static NSButton* ClosePromptButton(NSWindow* sheet, const std::string& answer) {
    NSMutableArray<NSButton*>* buttons = [NSMutableArray array];
    CollectPushButtons(sheet.contentView, buttons);
    NSButton* save = nil;
    NSButton* cancel = nil;
    NSButton* dontSave = nil;
    for (NSButton* button in buttons) {
        if (button.cell == sheet.defaultButtonCell || [button.keyEquivalent isEqualToString:@"\r"]) save = button;
        else if ([button.keyEquivalent isEqualToString:@"\033"]) cancel = button;
        else dontSave = button;
    }
    if (buttons.count != 3 || !save || !cancel || !dontSave) return nil;
    return answer == "save" ? save : answer == "cancel" ? cancel : answer == "dontSave" ? dontSave : nil;
}

@implementation MagerieWindowController {
    __weak MagerieDocument* _magerieDocument;
    void (^_pendingSaveCompletion)(BOOL success);
    // The board's name (JS magerie.document.setName): the window's title, so
    // the Window menu and Mission Control tell windows apart.
    NSString* _boardName;
}

// NSDocument names the window after its file; the board's name is what the
// person reads in the title bar pill and says to an agent, so it wins.
- (NSString*)windowTitleForDocumentDisplayName:(NSString*)displayName {
    return _boardName.length > 0 ? _boardName : displayName;
}

- (instancetype)initWithDocument:(MagerieDocument*)document {
    // Create the MagerieWindow with the document file path (if opening from Finder).
    // The path is set on App BEFORE JS initialization so JS can read it on mount.
    NSRect frame = NSMakeRect(100, 100, magerie::kDefaultClientWidth, magerie::kDefaultClientHeight);
    // Test binary (--test): make the window hermetic AND the same size as the
    // Windows test window. Two separate things, and #615 conflated them:
    //
    //   1. Never restore or persist an autosaved frame. This is the whole of
    //      the hermeticity fix - a run's result must not depend on whatever
    //      frame the last interactive session left in this bundle id's
    //      preferences. It lives in the `if (!testMode)` around
    //      setFrameAutosaveName below.
    //   2. Pin the SIZE. #615 filled the visible screen here instead, because
    //      the window frame bounds the readback framebuffer that readPixel
    //      assertions sample (setWindowSize now grows the window too, see
    //      SetWindowResizeCallback below), and a store falling back to the default put a
    //      bottom-of-Inspector glyph outside it.
    //
    // Filling the screen made the Mac test viewport whatever the box reports
    // (1728x1000 on one Mac), which is no contract, and let a Mac-authored board
    // rely on space Windows does not have. Pinning it costs one Mac-only
    // readPixel assertion (video-timeline-volume-ramps; its property is covered
    // on both platforms by the twin in video-timeline-transform-keys).
    //
    // So the size is pinned, and it matches kTestClientWidth / kTestClientHeight
    // in platform/windows/WinMain.cpp. js/tests/test-viewport-parity.test.tsx
    // holds both platforms to it. The shipping window is unaffected.
    static constexpr CGFloat kTestWindowWidth  = magerie::kDefaultClientWidth;
    static constexpr CGFloat kTestWindowHeight = magerie::kDefaultClientHeight;
    const bool testMode = magerie::g_testConfig.testMode;
    if (testMode) frame = NSMakeRect(100, 100, kTestWindowWidth, kTestWindowHeight);
    NSString* docPath = document.fileURL ? document.fileURL.path : nil;
    MagerieWindow* window = [[MagerieWindow alloc] initWithFrame:frame documentFilePath:docPath];

    self = [super initWithWindow:window];
    if (self) {
        _magerieDocument = document;

        // Set unique frame autosave name for state restoration (not in the
        // test binary, see above).
        s_windowCounter++;
        if (!testMode) {
            NSString* autosaveName = [NSString stringWithFormat:@"MagerieWindow-%lu",
                                      (unsigned long)s_windowCounter];
            [window setFrameAutosaveName:autosaveName];
        }

        // Enable automatic window tabbing
        window.tabbingMode = NSWindowTabbingModeAutomatic;

        // Wire App callbacks for document lifecycle
        [self wireDocumentCallbacks];

        // Test setWindowSize grows the real window, so the drawable and
        // readPixel reach the whole layout (#922 M16, the WinMain twin); a
        // replay sizes its window to the take's the same way (App::ResizeWindow).
        // AppKit clamps a window taller than the screen to its visible height
        // and moves it, and setContentSize: kept the moved top-left: a suite
        // that grew the window left every later one a window elsewhere on
        // screen, and the tablet moves (CGEvents, placed on screen) missed it.
        // So the whole frame is set, top-left where the window was at the
        // first call, and the runner's size restore before every suite puts
        // it back (suite-globals-window-place.test.tsx). windowDidResize:
        // resizes the renderer before it returns.
        magerie::App* app = [window getApp];
        if (app) {
            __weak MagerieWindow* weakWindow = window;
            auto topLeft = std::make_shared<std::optional<NSPoint>>();
            app->SetWindowResizeCallback([weakWindow, topLeft](int w, int h) {
                MagerieWindow* win = weakWindow;
                if (!win) return;
                if (!*topLeft) *topLeft = NSMakePoint(NSMinX(win.frame), NSMaxY(win.frame));
                NSRect frame = [win frameRectForContentRect:NSMakeRect(0, 0, w, h)];
                frame.origin = NSMakePoint((*topLeft)->x, (*topLeft)->y - NSHeight(frame));
                [win setFrame:frame display:YES];
            });
            // The room the window's screen has for content: its visible
            // frame (the menu bar and Dock out) less the title bar. A
            // replay bigger than this does not play (TakePlayer::Fit).
            app->SetScreenRoomCallback([weakWindow](int& w, int& h) {
                MagerieWindow* win = weakWindow;
                NSScreen* screen = win.screen ?: NSScreen.mainScreen;
                if (!win || !screen) return false;
                const NSRect content = [win contentRectForFrameRect:screen.visibleFrame];
                w = static_cast<int>(std::floor(NSWidth(content)));
                h = static_cast<int>(std::floor(NSHeight(content)));
                return w > 0 && h > 0;
            });
        }

        // Set shouldCascadeWindows for NSWindowController's built-in cascading
        self.shouldCascadeWindows = YES;
    }
    return self;
}

- (void)showWindow:(id)sender {
    if (magerie::g_testConfig.WindowlessMacTest()) {
        // Establish the responder AppKit would choose on the first show.
        // The native key and menu injectors still use its responder chain.
        MagerieWindow* window = (MagerieWindow*)self.window;
        if (!window.firstResponder || window.firstResponder == window) {
            [window makeFirstResponder:window.metalView];
        }
        return;
    }
    [super showWindow:sender];
}

- (void)wireDocumentCallbacks {
    MagerieWindow* window = (MagerieWindow*)self.window;
    magerie::App* app = [window getApp];
    if (!app) return;

    __weak MagerieWindowController* weakSelf = self;

    // JS calls magerie.document.setDirty(true/false) → update NSDocument change
    // count. On the main thread (JS's) it lands at once: queued, a quit Apple
    // Event already waiting runs first (AppKit hands over a pending event
    // before the main queue), and its review finds the board still edited
    // after JS read it clean, so the quit waits on a save sheet (#1122).
    app->SetDocumentEditedCallback([weakSelf](bool edited) {
        void (^apply)(void) = ^{
            MagerieWindowController* strongSelf = weakSelf;
            if (!strongSelf) return;
            MagerieDocument* doc = strongSelf->_magerieDocument;
            if (!doc) return;
            [doc updateChangeCount:edited ? NSChangeDone : NSChangeCleared];
        };
        if ([NSThread isMainThread]) apply();
        else dispatch_async(dispatch_get_main_queue(), apply);
    });

    app->SetDocumentNameCallback([weakSelf](const std::string& name) {
        NSString* title = [NSString stringWithUTF8String:name.c_str()];
        dispatch_async(dispatch_get_main_queue(), ^{
            MagerieWindowController* strongSelf = weakSelf;
            if (!strongSelf) return;
            strongSelf->_boardName = title;
            if (strongSelf.document) [strongSelf synchronizeWindowTitleWithDocumentName];
            else if (title.length > 0) strongSelf.window.title = title;
        });
    });

    // JS calls magerie.document.setFilePath(path) → update proxy icon
    // Copy the string before dispatch — the reference is dangling by the time the block runs.
    app->SetDocumentPathCallback([weakSelf](const std::string& path) {
        std::string pathCopy = path;
        dispatch_async(dispatch_get_main_queue(), ^{
            MagerieWindowController* strongSelf = weakSelf;
            if (!strongSelf) return;

            NSString* nsPath = [NSString stringWithUTF8String:pathCopy.c_str()];
            if (!nsPath) return;
            MagerieDocument* doc = strongSelf->_magerieDocument;
            if (nsPath.length == 0) {
                // An untitled board (File > New): no proxy icon, and the
                // document lets go of the last file.
                [strongSelf.window setRepresentedURL:nil];
                if (doc.fileURL) [doc adoptFile:nil];
                return;
            }
            NSURL* url = [NSURL fileURLWithPath:nsPath];

            // Update represented URL (drives proxy icon)
            [strongSelf.window setRepresentedURL:url];

            // NSDocument follows the open file: another file is adopted as its
            // own (adoptFile:); the same file keeps what its last read or save
            // recorded.
            if (doc && ![doc.fileURL.URLByResolvingSymlinksInPath.path isEqualToString:url.URLByResolvingSymlinksInPath.path]) {
                [doc adoptFile:url];
            }
        });
    });

    // Saving: NSDocument -> requestSaveWithCompletion -> App::RequestDocumentSave
    // -> the JS handler magerie.document.onSaveRequested installed -> JS saves
    // and calls completeSave(bool) -> App::CompleteDocumentSave -> completion.
    // The save-request callback is JS's: do NOT set it here. A no-op set here
    // once replaced the JS handler whenever JS registered first (App's first
    // effects run inside JS init, before this wiring), and every Save from
    // the menu or the save panel silently did nothing.

    // Document commands for the dev/test injection surface (the golden path):
    // run File > Save and a Save As to a given path through NSDocument, the
    // same route the menu and the save panel take (saveDocument: and
    // saveToURL:... NSSaveAsOperation, which is what NSDocument calls once the
    // panel returns a path). Async on the main queue, like a menu action: the
    // caller polls for the result. "save" on an untitled document would open
    // the save panel; callers Save As first. Each answers false when it will
    // not run (no document, a path Open Recent does not list), as on Windows;
    // "answerSave" is Windows' save-dialog answer, which NSDocument's Save As
    // has no use for.
    app->SetDocumentCommandCallback([weakSelf, app](const std::string& command, const std::string& path) -> bool {
        if (command == "newWindow") {
            // File > New Window: the menu item's own action.
            dispatch_async(dispatch_get_main_queue(), ^{
                [[NSDocumentController sharedDocumentController] newDocument:nil];
            });
            return true;
        }
        if (command == "openWindow") {
            // A file in a window of its own, as a double-click in Finder
            // opens it (a .mgr opens as a replay, docs/design/record-mode.md).
            if (path.empty()) return false;
            NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path.c_str()]];
            dispatch_async(dispatch_get_main_queue(), ^{
                [[NSDocumentController sharedDocumentController] openDocumentWithContentsOfURL:url
                                                                                       display:YES
                                                                             completionHandler:^(NSDocument*, BOOL, NSError*) {}];
            });
            return true;
        }
        if (command == "appMenu") {
            // The app menu's item titled `path` (Magerie > About Magerie),
            // its action sent through this window's responder chain, as the
            // menu does when the window is key (tests run in the background,
            // where no window is). False when the menu has no such item or
            // nothing takes its action.
            MagerieWindowController* strongSelf = weakSelf;
            if (!strongSelf || path.empty()) return false;
            NSString* want = [NSString stringWithUTF8String:path.c_str()];
            for (NSMenuItem* item in [NSApp mainMenu].itemArray.firstObject.submenu.itemArray) {
                if (![item.title isEqualToString:want]) continue;
                if (item.target) return [NSApp sendAction:item.action to:item.target from:item];
                NSResponder* responder = strongSelf.window.firstResponder ?: strongSelf.window;
                return [responder tryToPerform:item.action with:item];
            }
            return false;
        }
        if (command == "quit") {
            // An agent window's quit (magerie stop, docs/agent-edit-session.md):
            // the session saved or discarded first, so the app ends with no save
            // prompt, its documents marked clean. A person's window never takes
            // it, and neither does one with a sheet up (Windows' twin refuses
            // while its prompt is open).
            MagerieWindowController* strongSelf = weakSelf;
            if (!magerie::g_testConfig.AgentWindow() || !strongSelf || strongSelf.window.attachedSheet) return false;
            dispatch_async(dispatch_get_main_queue(), ^{
                for (NSDocument* doc in [NSDocumentController sharedDocumentController].documents) {
                    [doc updateChangeCount:NSChangeCleared];
                }
                [NSApp terminate:nil];
            });
            return true;
        }
        if (command == "close") {
            // The window's close, as File > Close sends it (#711). An edited
            // document answers with NSDocument's save sheet. Under --test only
            // then: a close that went through would end the harness.
            MagerieWindowController* strongSelf = weakSelf;
            if (!strongSelf || !strongSelf.window) return false;
            if (magerie::g_testConfig.testMode && !strongSelf->_magerieDocument.isDocumentEdited) return false;
            __weak NSWindow* weakWindow = strongSelf.window;
            dispatch_async(dispatch_get_main_queue(), ^{ [weakWindow performClose:nil]; });
            return true;
        }
        if (command == "closePrompt") {
            // The save prompt is NSDocument's sheet on the window. "" asks
            // whether it is up; "save", "dontSave" or "cancel" presses that
            // button, as a click would, on the main queue (a Don't Save
            // closes the window, never inside the caller's JS).
            MagerieWindowController* strongSelf = weakSelf;
            NSWindow* sheet = strongSelf ? strongSelf.window.attachedSheet : nil;
            if (path.empty()) {
                // Each sheet's text once, on stderr, the first time it is asked about.
                static __weak NSWindow* logged = nil;
                if (sheet && sheet != logged && ![sheet isKindOfClass:[NSSavePanel class]]) {
                    logged = sheet;
                    NSMutableArray<NSString*>* text = [NSMutableArray array];
                    CollectSheetText(sheet.contentView, text);
                    fprintf(stderr, "[document] attached sheet: %s\n", [text componentsJoinedByString:@" | "].UTF8String);
                }
                return sheet != nil;
            }
            if (!sheet) return false;
            if ([sheet isKindOfClass:[NSSavePanel class]]) {
                // An untitled document asks with the Save panel (Save, Delete,
                // Cancel). It runs out of process, so its buttons are out of
                // reach: Save is its ok:, Cancel its cancel:, and Delete is
                // NSDocument's own, which no command presses.
                NSSavePanel* panel = (NSSavePanel*)sheet;
                if (path != "save" && path != "cancel") return false;
                const bool save = path == "save";
                dispatch_async(dispatch_get_main_queue(), ^{ if (save) [panel ok:nil]; else [panel cancel:nil]; });
                return true;
            }
            NSButton* button = ClosePromptButton(sheet, path);
            if (!button) return false;
            dispatch_async(dispatch_get_main_queue(), ^{ [button performClick:nil]; });
            return true;
        }
        if (command != "save" && command != "saveAs" && command != "openRecent") return false;
        if (command != "save" && path.empty()) return false;
        MagerieWindowController* controller = weakSelf;
        if (!controller || !controller->_magerieDocument) return false;
        // Save on an untitled board would put up the save panel, which
        // nobody answers under --test: false, and the caller Saves As. The
        // JS layer's path, set in this turn; the document's fileURL follows
        // it a main-queue turn later.
        if (command == "save" && app->GetDocumentFilePath().empty()) return false;
        // A path the recents list does not hold has no Open Recent item: false.
        // The list JS last pushed, not the submenu, which rebuilds a main-queue
        // turn after each push (SetRecentDocumentsCallback below).
        if (command == "openRecent" && !app->HasRecentDocument(path)) return false;
        std::string commandCopy = command;
        std::string pathCopy = path;
        dispatch_async(dispatch_get_main_queue(), ^{
            MagerieWindowController* strongSelf = weakSelf;
            if (!strongSelf) return;
            MagerieDocument* doc = strongSelf->_magerieDocument;
            if (!doc) return;
            if (commandCopy == "save") {
                [doc saveDocument:nil];
            } else if (commandCopy == "openRecent") {
                // The File > Open Recent item for this path, as the submenu
                // holds it, its action sent through this window's responder
                // chain: what the menu does when the window is key. Tests run
                // in the background, where no window is key.
                NSString* want = [NSString stringWithUTF8String:pathCopy.c_str()];
                NSMenuItem* found = nil;
                for (NSMenuItem* item in MagerieFindOpenRecentMenu().itemArray) {
                    if ([item.representedObject isKindOfClass:[NSString class]] && [(NSString*)item.representedObject isEqualToString:want]) { found = item; break; }
                }
                NSResponder* responder = strongSelf.window.firstResponder ?: strongSelf.window;
                if (!found || ![responder tryToPerform:found.action with:found])
                    NSLog(@"[golden-path] Open Recent: no item for %@", want);
            } else {
                NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:pathCopy.c_str()]];
                NSString* type = doc.fileType ?: [[NSDocumentController sharedDocumentController] defaultType];
                [doc saveToURL:url ofType:type forSaveOperation:NSSaveAsOperation completionHandler:^(NSError* _Nullable error) {
                    if (error) NSLog(@"[golden-path] Save As failed: %@", error.localizedDescription);
                }];
            }
        });
        return true;
    });

    // JS pushes the recents list via magerie.setRecentDocuments(); rebuild the
    // native "Open Recent" submenu from it. Items open in place through
    // magerieOpenRecent: (target nil -> responder chain -> the key window's
    // MetalView). Each window owns its own App and pushes into the one
    // process-shared submenu found by MagerieFindOpenRecentMenu(). Every
    // window's list is the shared settings store's (#278: a change starts
    // from the store and every window follows it, useRecentsFollowStore), so
    // whichever window pushes last pushes the same list.
    app->SetRecentDocumentsCallback([](const std::vector<std::string>& paths) {
        std::vector<std::string> pathsCopy = paths;
        dispatch_async(dispatch_get_main_queue(), ^{
            NSMenu* recentMenu = MagerieFindOpenRecentMenu();
            if (!recentMenu) return;
            [recentMenu removeAllItems];
            for (const auto& p : pathsCopy) {
                NSString* path = [NSString stringWithUTF8String:p.c_str()];
                if (path.length == 0) continue;
                NSString* title = path.lastPathComponent.stringByDeletingPathExtension;
                if (title.length == 0) title = path.lastPathComponent;
                NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:title
                                                              action:@selector(magerieOpenRecent:)
                                                       keyEquivalent:@""];
                item.representedObject = path;
                item.toolTip = path;  // full path on hover (filenames can collide)
                [recentMenu addItem:item];
            }
            if (pathsCopy.empty()) {
                NSMenuItem* none = [[NSMenuItem alloc] initWithTitle:@"No Recent Documents"
                                                             action:nil keyEquivalent:@""];
                [none setEnabled:NO];
                [recentMenu addItem:none];
            } else {
                [recentMenu addItem:[NSMenuItem separatorItem]];
                [recentMenu addItemWithTitle:@"Clear Menu"
                                      action:@selector(magerieClearRecent:)
                               keyEquivalent:@""];
            }
        });
    });
}

- (void)requestSaveWithCompletion:(void (^)(BOOL success))completion savePath:(NSString*)savePath {
    MagerieWindow* window = (MagerieWindow*)self.window;
    magerie::App* app = [window getApp];
    if (!app) {
        if (completion) completion(NO);
        return;
    }

    // Ask the App to save via JS, passing the target path from NSDocument.
    std::string pathStr = savePath ? [savePath UTF8String] : "";
    app->RequestDocumentSave(pathStr, [completion](bool success) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (completion) completion(success ? YES : NO);
        });
    });
}

- (void)windowDidLoad {
    [super windowDidLoad];
}

@end
