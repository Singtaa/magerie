// DialogProvider - Cross-platform native dialog abstraction
#pragma once

#include <string>
#include <vector>
#include <functional>
#include <memory>

namespace magerie {

// A dialog belongs to the window whose App asked for it (#748): each window
// has its own App and JS runtime, and a dialog on another window (the key
// window, say) did not keep the asking one open. Each options struct carries
// that window as `parentWindow`, the platform's native handle (NSWindow* on
// macOS, HWND on Windows; BindingServices::dialogParentWindow). Null means no window
// asked (headless): the provider falls back to the key / active window.
//
// Dialog button style
enum class DialogButtonStyle {
    Default,     // Normal button
    Cancel,      // Cancel/escape action
    Destructive  // Dangerous action (red on macOS)
};

// Alert dialog options
struct AlertOptions {
    std::string title;
    std::string message;
    std::vector<std::string> buttons;  // Button labels, first is default
    int defaultButtonIndex = 0;        // Which button is default (Enter key)
    int cancelButtonIndex = -1;        // Which button is cancel (Escape key), -1 = none
    bool isDestructive = false;        // First button is destructive action
    void* parentWindow = nullptr;      // The asking App's window (DialogParentWindow)
};

// Result callback - receives index of clicked button
using AlertCallback = std::function<void(int buttonIndex)>;

// Open panel options
struct OpenPanelOptions {
    std::string title;
    bool directory = false;         // Pick directories instead of files
    bool multiple = false;          // Allow multiple selection
    std::vector<std::string> allowedExtensions;  // Empty = all files
    std::string defaultPath;        // Initial directory (empty = OS default / last-used)
    void* parentWindow = nullptr;   // The asking App's window (DialogParentWindow)
};

// Result callback - receives selected paths (empty if cancelled)
using OpenPanelCallback = std::function<void(std::vector<std::string> paths)>;

// Save panel options
struct SavePanelOptions {
    std::string title;
    std::string defaultFileName;
    std::string defaultPath;        // Initial directory (empty = OS default / last-used)
    std::vector<std::string> allowedExtensions;  // Empty = all files
    void* parentWindow = nullptr;   // The asking App's window (DialogParentWindow)
};

// Result callback - receives selected path (empty string if cancelled)
using SavePanelCallback = std::function<void(std::string path)>;

// Eyedropper callback - receives hex color or empty string if cancelled
using EyedropperCallback = std::function<void(const std::string& hexColor)>;

// Dialog provider interface
class DialogProvider {
public:
    virtual ~DialogProvider() = default;

    // Show alert dialog
    // Returns immediately, calls callback when user responds
    virtual void ShowAlert(const AlertOptions& options, AlertCallback callback) = 0;

    // Show open panel (file/folder picker)
    // Returns immediately, calls callback with selected paths (empty if cancelled)
    virtual void ShowOpenPanel(const OpenPanelOptions& options, OpenPanelCallback callback) = 0;

    // Show save panel (file save dialog)
    // Returns immediately, calls callback with selected path (empty string if cancelled)
    virtual void ShowSavePanel(const SavePanelOptions& options, SavePanelCallback callback) = 0;

    // Show native eyedropper (screen color sampler)
    // Returns immediately, calls callback with hex color or empty string if cancelled
    virtual void ShowEyedropper(EyedropperCallback callback) = 0;

    // Open a URL in the system default browser
    virtual void OpenUrl(const std::string& url) = 0;

    // The person's videos folder (Mac ~/Movies, Windows Videos); "" when the
    // system names none.
    virtual std::string VideosFolder() = 0;

    // The file shown, selected, in Finder / Explorer. False when the system
    // cannot show it (no such file).
    virtual bool RevealInFileManager(const std::string& path) = 0;

    // The file into the Trash / Recycle Bin, where Put Back / Restore brings
    // it back. False with `error` in words when it cannot be moved.
    virtual bool MoveToTrash(const std::string& path, std::string& error) = 0;

    // Tests (#766, the macOS ARC conversion): run the REAL ShowAlert /
    // ShowEyedropper with only the system call that presents them replaced,
    // to watch the native dialog object's lifetime. "arm" replaces it (and
    // lifts the test-mode suppression for these two); "complete" answers the
    // presented dialog as the system would; "disarm" restores. Every op
    // returns the state: how many were presented, and whether the last one's
    // object is still alive. Unsupported (supported = false) by default.
    // `sheet` (#748): where the last alert went, "owner" (a sheet on its
    // parentWindow), "other" (a sheet on another window) or "modal".
    // `alerts`: the probe covers ShowAlert too (macOS); Windows probes only
    // the eyedropper. "cancel" answers the presented eyedropper as an Esc
    // would, where the platform supports it.
    struct PresentProbeState {
        bool supported = false;
        bool alerts = false;
        int presented = 0;
        bool alive = false;
        std::string sheet;
    };
    virtual PresentProbeState PresentProbeForTests(const std::string& op) = 0;

    // Under --test (launches once stood on a save sheet, bouncing in the
    // Dock): the native windows the app showed WITHOUT this provider since
    // the last call, oldest first. An NSDocument
    // sheet, a system panel, an app-modal window; each once while it stays
    // up. An app-modal one is aborted when it is found: it holds the main
    // thread, so no test could answer it. The test runner reports each as an
    // unexpected "native" dialog unless the test expected it, and closes the
    // unexpected ones. Empty where the platform has no watch (Windows today).
    struct ForeignWindow {
        long long id = 0;
        std::string title;     // "<sheet|panel|modal|window> <class>[ "<title>"]"
        std::string message;   // the text it shows, where it can be read
        double atMs = 0;       // system clock, ms since the epoch
    };
    virtual std::vector<ForeignWindow> TakeForeignWindowsForTests() { return {}; }
    // Closes one as its Cancel (or Escape) would, if it is still up.
    virtual void DismissForeignWindowForTests(long long id) { (void)id; }
};

// The process's dialog provider: the one spelling of PlatformServices'
// dialogs (runtime/PlatformServices.h). Fails loudly before install.
DialogProvider& GetDialogs();

// The button an alert nobody can see is answered with (a headless app): its
// Cancel; a lone button (an OK) when that is all it has; else a button
// labelled Cancel; else the default. Nothing a person did not choose (a
// discard, a replace) happens because nobody was there.
int UnattendedAlertAnswer(const AlertOptions& options);

// A dialog answered with nobody there (headless, --test), into the
// instance's log (runtime/AgentLog.h) as "suppressed: <title>, answered
// <answer>"; a tool call it happened during names it in its result.
void NoteSuppressedDialog(const std::string& title, const std::string& answer);

// The label of button index in the alert, for the log.
std::string AlertButtonLabel(const AlertOptions& options, int index);

} // namespace magerie
