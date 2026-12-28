// AppleDialogProvider - Native dialog implementation for macOS using NSAlert
#import <Cocoa/Cocoa.h>
#include <cstdio>
#include <cstdlib>
#include <pwd.h>
#include <string>
#include <unistd.h>
#include "dialogs/DialogProvider.h"
#include "runtime/AgentLog.h"
#include "runtime/TestConfig.h"
#include "platform/apple/shared/AppleDialogProvider.h"
#include "platform/apple/shared/AppleForeignWindowWatch.h"

// Helper: convert NSColor to hex string "#rrggbb" or "#rrggbbaa" (when alpha < 1.0)
static std::string HexFromNSColor(NSColor* color) {
    NSColor* rgb = [color colorUsingColorSpace:[NSColorSpace sRGBColorSpace]];
    if (!rgb) rgb = color;
    CGFloat r, g, b, a;
    [rgb getRed:&r green:&g blue:&b alpha:&a];
    char buf[10];
    if (a < 1.0 - 0.002) {
        snprintf(buf, sizeof(buf), "#%02x%02x%02x%02x",
            (int)(r * 255 + 0.5), (int)(g * 255 + 0.5), (int)(b * 255 + 0.5), (int)(a * 255 + 0.5));
    } else {
        snprintf(buf, sizeof(buf), "#%02x%02x%02x",
            (int)(r * 255 + 0.5), (int)(g * 255 + 0.5), (int)(b * 255 + 0.5));
    }
    return std::string(buf);
}

namespace magerie {

// The system call each dialog makes to present, replaceable by a test
// (DialogProvider::PresentProbeForTests). The probe keeps the completion
// for "complete" and only a WEAK reference to the dialog object: whatever
// keeps the object alive while it is up has to be the dialog's own
// completion handler, as it is with the real system call.
namespace {
struct PresentProbe {
    bool armed = false;
    int presented = 0;
    __weak id object = nil;
    void (^complete)(void) = nil;
    std::string sheet;   // where the last alert went (PresentProbeState::sheet)
};
PresentProbe& Probe() {
    static PresentProbe probe;
    return probe;
}

void PresentSampler(NSColorSampler* sampler, void (^handler)(NSColor* _Nullable)) {
    PresentProbe& p = Probe();
    if (p.armed) {
        p.object = sampler;
        p.complete = ^{ handler([NSColor colorWithSRGBRed:1 green:0 blue:0 alpha:1]); };
        p.presented++;
        return;
    }
    [sampler showSamplerWithSelectionHandler:handler];
}

// The window a dialog's sheet goes on (#748): the asking App's window, so
// AppKit keeps that window open under it. A window that has closed since it
// asked gets no sheet (app-modal; its answer goes nowhere, the App released
// it). No asking window (headless): the key window, app-modal without one.
NSWindow* SheetWindow(NSWindow* owner) {
    if (owner) return owner.isVisible ? owner : nil;
    return [NSApp keyWindow];
}

void PresentAlert(NSAlert* alert, NSWindow* owner, void (^handler)(NSModalResponse)) {
    PresentProbe& p = Probe();
    NSWindow* window = SheetWindow(owner);
    if (p.armed) {
        // The test host deliberately leaves its window unordered. Record
        // which owner would get the sheet without presenting anything.
        if (owner && g_testConfig.WindowlessMacTest()) window = owner;
        p.sheet = !window ? "modal" : window == owner ? "owner" : "other";
        p.object = alert;
        p.complete = ^{ handler(NSAlertFirstButtonReturn); };
        p.presented++;
        return;
    }
    if (window) {
        [alert beginSheetModalForWindow:window completionHandler:handler];
    } else {
        handler([alert runModal]);
    }
}
}  // namespace

// A headless app has no window to put a dialog on and nobody to answer it
// (docs/design/headless.md): every dialog is answered at once, as in test
// mode, and the answer logged, so it never blocks the agent server.
static bool HeadlessApp() { return g_testConfig.HeadlessApp(); }

class AppleDialogProvider : public DialogProvider {
public:
    AppleDialogProvider() {
        if (g_testConfig.testMode) StartForeignWindowWatch();
    }
    std::vector<ForeignWindow> TakeForeignWindowsForTests() override { return TakeForeignWindows(); }
    void DismissForeignWindowForTests(long long id) override { DismissForeignWindow(id); }

    void ShowOpenPanel(const OpenPanelOptions& options, OpenPanelCallback callback) override {
        // Test mode: never present a blocking modal (it hangs the headless run
        // waiting for a click). Report to stderr + return the cancelled result.
        if (g_testConfig.testMode || HeadlessApp()) {
            fprintf(stderr, "[%s] suppressed Open panel (no modal)\n", HeadlessApp() ? "headless" : "test-mode");
            NoteSuppressedDialog(options.title.empty() ? "Open" : options.title, "Cancel");
            if (callback) callback({});
            return;
        }
        OpenPanelOptions optsCopy = options;
        NSWindow* owner = (__bridge NSWindow*)options.parentWindow;

        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool {
                NSOpenPanel* panel = [NSOpenPanel openPanel];

                if (!optsCopy.title.empty()) {
                    NSString* titleStr = [NSString stringWithUTF8String:optsCopy.title.c_str()];
                    if (titleStr) [panel setTitle:titleStr];
                }

                [panel setCanChooseFiles:!optsCopy.directory];
                [panel setCanChooseDirectories:optsCopy.directory];
                [panel setAllowsMultipleSelection:optsCopy.multiple];

                // Initial directory (when supplied) — overrides AppKit's
                // last-used location. Only set if the path resolves to
                // an actual directory; `fileExistsAtPath:` returns YES
                // for files too, so we use the `isDirectory:` form and
                // gate on the out-parameter to avoid lying to AppKit
                // about the URL kind.
                if (!optsCopy.defaultPath.empty()) {
                    NSString* pathStr = [NSString stringWithUTF8String:optsCopy.defaultPath.c_str()];
                    if (pathStr) {
                        BOOL isDir = NO;
                        if ([[NSFileManager defaultManager] fileExistsAtPath:pathStr isDirectory:&isDir] && isDir) {
                            [panel setDirectoryURL:[NSURL fileURLWithPath:pathStr isDirectory:YES]];
                        }
                    }
                }

                // File type filtering
                if (!optsCopy.allowedExtensions.empty()) {
                    NSMutableArray* types = [NSMutableArray array];
                    for (const auto& ext : optsCopy.allowedExtensions) {
                        NSString* nsExt = [NSString stringWithUTF8String:ext.c_str()];
                        if (nsExt) [types addObject:nsExt];
                    }
                    if (types.count > 0) {
                        [panel setAllowedFileTypes:types];
                    }
                }

                NSWindow* window = SheetWindow(owner);
                auto handler = ^(NSModalResponse response) {
                    std::vector<std::string> paths;
                    if (response == NSModalResponseOK) {
                        for (NSURL* url in [panel URLs]) {
                            if (url.path) {
                                paths.push_back([url.path UTF8String]);
                            }
                        }
                    }
                    if (callback) {
                        callback(paths);
                    }
                };

                if (window) {
                    [panel beginSheetModalForWindow:window completionHandler:handler];
                } else {
                    NSModalResponse response = [panel runModal];
                    handler(response);
                }
            }
        });
    }

    void ShowSavePanel(const SavePanelOptions& options, SavePanelCallback callback) override {
        if (g_testConfig.testMode || HeadlessApp()) {
            fprintf(stderr, "[%s] suppressed Save panel (no modal)\n", HeadlessApp() ? "headless" : "test-mode");
            NoteSuppressedDialog(options.title.empty() ? "Save" : options.title, "Cancel");
            if (callback) callback("");
            return;
        }
        SavePanelOptions optsCopy = options;
        NSWindow* owner = (__bridge NSWindow*)options.parentWindow;

        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool {
                NSSavePanel* panel = [NSSavePanel savePanel];

                if (!optsCopy.title.empty()) {
                    NSString* titleStr = [NSString stringWithUTF8String:optsCopy.title.c_str()];
                    if (titleStr) [panel setTitle:titleStr];
                }

                if (!optsCopy.defaultFileName.empty()) {
                    NSString* nameStr = [NSString stringWithUTF8String:optsCopy.defaultFileName.c_str()];
                    if (nameStr) [panel setNameFieldStringValue:nameStr];
                }

                // The folder to open in, only when it is a real directory (as
                // the open panel does).
                if (!optsCopy.defaultPath.empty()) {
                    NSString* dirStr = [NSString stringWithUTF8String:optsCopy.defaultPath.c_str()];
                    BOOL isDir = NO;
                    if (dirStr && [[NSFileManager defaultManager] fileExistsAtPath:dirStr isDirectory:&isDir] && isDir) {
                        [panel setDirectoryURL:[NSURL fileURLWithPath:dirStr isDirectory:YES]];
                    }
                }

                // File type filtering
                if (!optsCopy.allowedExtensions.empty()) {
                    NSMutableArray* types = [NSMutableArray array];
                    for (const auto& ext : optsCopy.allowedExtensions) {
                        NSString* nsExt = [NSString stringWithUTF8String:ext.c_str()];
                        if (nsExt) [types addObject:nsExt];
                    }
                    if (types.count > 0) {
                        [panel setAllowedFileTypes:types];
                    }
                }

                NSWindow* window = SheetWindow(owner);
                auto handler = ^(NSModalResponse response) {
                    std::string path;
                    if (response == NSModalResponseOK) {
                        NSURL* url = [panel URL];
                        if (url.path) {
                            path = [url.path UTF8String];
                        }
                    }
                    if (callback) {
                        callback(path);
                    }
                };

                if (window) {
                    [panel beginSheetModalForWindow:window completionHandler:handler];
                } else {
                    NSModalResponse response = [panel runModal];
                    handler(response);
                }
            }
        });
    }

    void ShowEyedropper(EyedropperCallback callback) override {
        if ((g_testConfig.testMode && !Probe().armed) || HeadlessApp()) {
            fprintf(stderr, "[%s] suppressed Eyedropper (no modal)\n", HeadlessApp() ? "headless" : "test-mode");
            NoteSuppressedDialog("Eyedropper", "Cancel");
            if (callback) callback("");
            return;
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool {
                NSColorSampler* sampler = [[NSColorSampler alloc] init];
                // Under ARC nothing else owns the sampler once this block
                // returns: its selection handler keeps it alive until the
                // user picks, then lets it go (which also breaks the
                // sampler -> handler -> sampler cycle).
                __block NSColorSampler* keepAlive = sampler;
                PresentSampler(sampler, ^(NSColor* _Nullable selectedColor) {
                    if (selectedColor && callback) {
                        std::string hex = HexFromNSColor(selectedColor);
                        callback(hex);
                    } else if (callback) {
                        callback("");
                    }
                    keepAlive = nil;
                });
            }
        });
    }

    void ShowAlert(const AlertOptions& options, AlertCallback callback) override {
        // Test mode: never present a blocking NSAlert. Log the message to stderr
        // and answer with the default button so callers proceed deterministically.
        if (HeadlessApp()) {
            // Cancel, or a lone OK (UnattendedAlertAnswer): nothing a person
            // did not choose happens because nobody was there.
            const int answer = UnattendedAlertAnswer(options);
            fprintf(stderr, "[headless] answered alert \"%s\" (%s) with button %d\n",
                    options.title.c_str(), options.message.c_str(), answer);
            NoteSuppressedDialog(options.title, AlertButtonLabel(options, answer));
            if (callback) callback(answer);
            return;
        }
        if (g_testConfig.testMode && !Probe().armed) {
            fprintf(stderr, "[test-mode] suppressed alert: %s - %s\n",
                    options.title.c_str(), options.message.c_str());
            const int answer = options.defaultButtonIndex >= 0 ? options.defaultButtonIndex : 0;
            NoteSuppressedDialog(options.title, AlertButtonLabel(options, answer));
            if (callback) callback(answer);
            return;
        }
        // Copy options for capture - the original may be destroyed before dispatch runs
        AlertOptions optsCopy = options;
        NSWindow* owner = (__bridge NSWindow*)options.parentWindow;

        // Must run on main thread
        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool {
                NSAlert* alert = [[NSAlert alloc] init];

                // Set title and message (with nil safety)
                NSString* titleStr = optsCopy.title.empty()
                    ? @"Alert"
                    : [NSString stringWithUTF8String:optsCopy.title.c_str()];
                NSString* messageStr = optsCopy.message.empty()
                    ? @""
                    : [NSString stringWithUTF8String:optsCopy.message.c_str()];

                // Fallback if UTF-8 conversion failed
                if (!titleStr) titleStr = @"Alert";
                if (!messageStr) messageStr = @"";

                [alert setMessageText:titleStr];
                [alert setInformativeText:messageStr];

                // Set alert style
                if (optsCopy.isDestructive) {
                    [alert setAlertStyle:NSAlertStyleCritical];
                } else {
                    [alert setAlertStyle:NSAlertStyleWarning];
                }

                // Add buttons (first button added is rightmost, which is the default position on macOS)
                for (size_t i = 0; i < optsCopy.buttons.size(); ++i) {
                    NSButton* button = [alert addButtonWithTitle:
                        [NSString stringWithUTF8String:optsCopy.buttons[i].c_str()]];

                    // Set keyboard shortcuts
                    if ((int)i == optsCopy.defaultButtonIndex) {
                        // Make this button respond to Return/Enter
                        [button setKeyEquivalent:@"\r"];
                    } else if ((int)i == optsCopy.cancelButtonIndex) {
                        // Make this button respond to Escape
                        [button setKeyEquivalent:@"\033"];
                    }
                }

                // Under ARC the completion handler keeps the alert alive
                // while its sheet is up, then lets it go.
                __block NSAlert* keepAlive = alert;
                PresentAlert(alert, owner, ^(NSModalResponse response) {
                    // NSAlertFirstButtonReturn = 1000, second = 1001, etc.
                    int buttonIndex = (int)(response - NSAlertFirstButtonReturn);
                    // A dialog event for the instance's log (runtime/AgentLog.h).
                    AgentLog::Append(AgentLog::Kind::Dialog, "answered by the person: " + (optsCopy.title.empty() ? std::string("Alert") : optsCopy.title) + ", " + AlertButtonLabel(optsCopy, buttonIndex));
                    if (callback) {
                        callback(buttonIndex);
                    }
                    keepAlive = nil;
                });
            }
        });
    }
    PresentProbeState PresentProbeForTests(const std::string& op) override {
        PresentProbe& p = Probe();
        @autoreleasepool {
            if (op == "arm") {
                p = PresentProbe{};
                p.armed = true;
            } else if (op == "complete") {
                void (^complete)(void) = p.complete;
                p.complete = nil;
                if (complete) complete();
            } else if (op == "disarm") {
                p = PresentProbe{};
            }
        }
        PresentProbeState s;
        s.supported = true;
        s.alerts = true;
        s.presented = p.presented;
        s.alive = p.object != nil;
        s.sheet = p.sheet;
        return s;
    }

    void OpenUrl(const std::string& url) override {
        std::string urlCopy = url;
        dispatch_async(dispatch_get_main_queue(), ^{
            NSString* urlStr = [NSString stringWithUTF8String:urlCopy.c_str()];
            if (urlStr) {
                NSURL* nsUrl = [NSURL URLWithString:urlStr];
                if (nsUrl) {
                    [[NSWorkspace sharedWorkspace] openURL:nsUrl];
                }
            }
        });
    }

    std::string VideosFolder() override {
        // A home the process was given ($HOME, as the golden path's sandbox
        // sets it) holds its Movies too, as it holds the settings and recents
        // (AppleFileSystem::HomeDir): NSFileManager answers with the
        // account's Movies whatever $HOME says, and a sandboxed run's take
        // landed in the person's own folder.
        if (const std::string given = GivenHome(); !given.empty()) return given + "/Movies";
        NSURL* url = [[NSFileManager defaultManager] URLsForDirectory:NSMoviesDirectory inDomains:NSUserDomainMask].firstObject;
        return url ? std::string(url.path.UTF8String) : std::string();
    }

    /** $HOME when it is not the account's own home, else "". */
    static std::string GivenHome() {
        const char* env = std::getenv("HOME");
        const struct passwd* pw = getpwuid(getuid());
        if (!env || !*env || !pw || !pw->pw_dir) return {};
        auto trimmed = [](std::string p) {
            while (p.size() > 1 && p.back() == '/') p.pop_back();
            return p;
        };
        const std::string home = trimmed(env);
        return home == trimmed(pw->pw_dir) ? std::string() : home;
    }

    bool RevealInFileManager(const std::string& path) override {
        NSString* p = [NSString stringWithUTF8String:path.c_str()];
        if (!p || ![[NSFileManager defaultManager] fileExistsAtPath:p]) return false;
        NSURL* url = [NSURL fileURLWithPath:p];
        dispatch_async(dispatch_get_main_queue(), ^{
            [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[ url ]];
        });
        return true;
    }

    bool MoveToTrash(const std::string& path, std::string& error) override {
        NSString* p = [NSString stringWithUTF8String:path.c_str()];
        if (!p) {
            error = "the path is not text";
            return false;
        }
        NSError* err = nil;
        if ([[NSFileManager defaultManager] trashItemAtURL:[NSURL fileURLWithPath:p] resultingItemURL:nil error:&err]) return true;
        error = err ? std::string(err.localizedDescription.UTF8String) : std::string("it could not be moved");
        return false;
    }
};

std::unique_ptr<DialogProvider> MakeAppleDialogProvider() {
    return std::make_unique<AppleDialogProvider>();
}

} // namespace magerie
