#include "platform/windows/WindowsCloseFlow.h"

#include "platform/windows/WindowsWindow.h"   // kAppNameW
#include "app/App.h"
#include "runtime/TestConfig.h"

#include <cwchar>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

static bool Handled(LRESULT* out, LRESULT value) {
    *out = value;
    return true;
}

// macOS gets the Save / Don't Save / Cancel sheet for free from NSDocument;
// Windows has to mirror it by hand on WM_CLOSE + WM_QUERYENDSESSION.
//
// g_documentDirty tracks whether the OPEN DOCUMENT has unsaved edits — NOT to
// be confused with MarkFrameDirty (a render-frame flag). It is fed by
// App::SetDocumentEditedCallback, which JS drives via magerie.document.setDirty
// (useDocumentLifecycle.ts), the same signal macOS routes into NSDocument's
// change count.
static bool g_documentDirty = false;

// WM_CLOSE re-entry guard. Set once the user has resolved the prompt — chose
// Don't Save, or a Save completed — so the close that follows (a direct
// DestroyWindow, or a WM_CLOSE re-posted from the save completion) falls
// straight through without prompting a second time.
static bool g_closeConfirmed = false;

// True while a Save started from the close prompt is still running. The save
// can be async (an untitled doc routes JS to the OS Save dialog, which runs on
// a worker thread and completes on a later main-thread drain), so a second
// close request meanwhile (impatient Alt+F4) is swallowed instead of stacking
// another prompt or double-posting WM_CLOSE.
static bool g_closeSaveInFlight = false;

// Set between WM_QUERYENDSESSION (dirty -> veto) and WM_ENDSESSION so the
// shutdown-block reason is registered exactly once and torn down once.
static bool g_shutdownBlocked = false;

// True while the save prompt's box is up (#711).
static bool g_closePromptOpen = false;

// Who asked (RequestClose) and waits to hear how the close ends.
static std::vector<std::function<void(bool)>> g_closeAsked;
static void SettleClose(bool closing) {
    for (auto& done : std::exchange(g_closeAsked, {})) done(closing);
}

// The app keeps running under the box (#711). MessageBoxW runs the OS's own
// modal loop until it closes, and the app's work (agent requests, JS timers,
// the main-thread queue, drawing) runs only in our frame loop, which waits
// below it: an agent got no answer while the box was up. The box's loop
// still dispatches our window's messages, so a timer on the window runs the
// frame loop's pass from here, as the live-resize path does from the OS's
// size/move loop (WM_SIZE in WinMain). Every close is posted, never sent, so
// no JS is on the stack when the box opens.
static constexpr UINT_PTR kClosePromptServiceTimer = 0x7110;
static constexpr UINT kClosePromptServiceMs = 16;

static void ServiceUnderClosePrompt(App* app) {
    if (!app) return;
    if (app->IsDirty() || app->WantsFrame()) {
        app->Update();   // serves as Service does, then lays out
        app->Render();
    } else {
        app->Service();
    }
}

// Test seam (#711). --test skips the box (nobody to click it); a test arms
// the next close to show the real one. In a test the box never closes or
// saves the harness: its answer is recorded instead, and a safety timer
// answers Cancel after kClosePromptSafetyMs, so a test whose box nothing
// answers still ends.
static bool g_closePromptArmedForTests = false;
static std::string g_closePromptChoiceForTests;
static constexpr UINT_PTR kClosePromptSafetyTimer = 0x7111;
static constexpr UINT kClosePromptSafetyMs = 5000;

// The prompt's box: the #32770 dialog owned by our window on this thread.
static HWND FindClosePromptBox(HWND owner) {
    struct Find { HWND owner; HWND box; } find{owner, nullptr};
    ::EnumThreadWindows(::GetCurrentThreadId(), [](HWND w, LPARAM p) -> BOOL {
        auto* f = reinterpret_cast<Find*>(p);
        wchar_t cls[16] = {};
        if (::GetClassNameW(w, cls, 16) && wcscmp(cls, L"#32770") == 0 && ::GetWindow(w, GW_OWNER) == f->owner) {
            f->box = w;
            return FALSE;
        }
        return TRUE;
    }, reinterpret_cast<LPARAM>(&find));
    return find.box;
}

static bool PressClosePromptButton(HWND owner, int id) {
    if (!g_closePromptOpen) return false;
    HWND box = FindClosePromptBox(owner);
    if (!box) return false;
    // What a click on the button sends: MessageBoxW returns its id.
    return ::PostMessageW(box, WM_COMMAND, MAKEWPARAM(id, BN_CLICKED), reinterpret_cast<LPARAM>(::GetDlgItem(box, id))) != 0;
}

bool HandleCloseMessage(HWND hwnd, App* app, UINT uMsg, WPARAM wParam, LPARAM lParam, LRESULT* out) {
    switch (uMsg) {
        // Save-on-close / save-on-quit prompt (#330 / #331). Mirrors the macOS
        // NSDocument Save / Don't Save / Cancel sheet, which Windows does not
        // provide for free. Every close route funnels here: the title-bar X,
        // Alt+F4, Ctrl+W, and JS app.window.close() all post SC_CLOSE ->
        // DefWindowProc -> WM_CLOSE.
        case WM_CLOSE: {
            // Fall straight through when there is nothing to confirm:
            //  - g_closeConfirmed: the user already chose Don't Save, or a Save
            //    completed and re-posted WM_CLOSE.
            //  - !g_documentDirty: a clean document — close immediately.
            //  - !app: JS never came up; there is nothing to lose.
            //  - test mode: a modal MessageBoxW would hang the headless runner
            //    with no one to click it (normal test shutdown goes through
            //    PostQuitMessage, not WM_CLOSE, so this only matters if a test
            //    drives app.window.close()).
            const bool testPrompt = g_testConfig.testMode && g_closePromptArmedForTests;
            if (g_closeConfirmed || !g_documentDirty || !app ||
                (g_testConfig.testMode && !testPrompt)) {
                SettleClose(true);
                return false;  // -> DefWindowProc -> DestroyWindow
            }

            // A Save started from a prior prompt is still running, or the
            // prompt is up already (an impatient Alt+F4). Swallow repeat
            // close requests rather than stack a second prompt.
            if (g_closeSaveInFlight || g_closePromptOpen) return Handled(out, 0);

            g_closePromptArmedForTests = false;
            if (testPrompt) ::SetTimer(hwnd, kClosePromptSafetyTimer, kClosePromptSafetyMs, nullptr);
            g_closePromptOpen = true;
            ::SetTimer(hwnd, kClosePromptServiceTimer, kClosePromptServiceMs, nullptr);
            int choice = ::MessageBoxW(hwnd,
                L"Do you want to save the changes you made to this document?\r\n\r\n"
                L"Your changes will be lost if you don't save them.",
                magerie::kAppNameW,
                MB_YESNOCANCEL | MB_ICONWARNING | MB_DEFBUTTON1);
            ::KillTimer(hwnd, kClosePromptServiceTimer);
            g_closePromptOpen = false;

            if (testPrompt) {
                ::KillTimer(hwnd, kClosePromptSafetyTimer);
                g_closePromptChoiceForTests = choice == IDYES ? "save" : choice == IDNO ? "dontSave" : "cancel";
                SettleClose(choice == IDNO);
                return Handled(out, 0);  // A test's prompt closes and saves nothing.
            }

            if (choice == IDCANCEL) {
                SettleClose(false);
                return Handled(out, 0);  // Stay open.
            }
            if (choice == IDNO) {
                g_closeConfirmed = true;   // Don't Save: close, lose the work.
                SettleClose(true);
                ::DestroyWindow(hwnd);
                return Handled(out, 0);
            }

            // IDYES — save, then close on success. RequestDocumentSave routes
            // to JS (onSaveRequested), which writes the .mage for a titled doc,
            // or shows the OS Save dialog for an untitled one, then calls
            // magerie.document.completeSave(success) -> CompleteDocumentSave ->
            // this completion, with false when the save failed (#821). Both
            // paths complete after RequestDocumentSave returns: the save waits
            // for the layer files first (#317), and the untitled path for the
            // dialog's main-thread callback too. Either way we PostMessage rather
            // than DestroyWindow directly, so the window is never torn down from
            // inside the save call's own stack (#331 open-Q2).
            g_closeSaveInFlight = true;
            app->RequestDocumentSave("", [hwnd](bool success) {
                g_closeSaveInFlight = false;
                if (success) {
                    g_closeConfirmed = true;
                    ::PostMessageW(hwnd, WM_CLOSE, 0, 0);
                } else {
                    SettleClose(false);
                }
                // On failure / cancel: stay open (g_closeConfirmed stays false).
                // The user can retry, choose Don't Save, or keep editing.
            });
            return Handled(out, 0);
        }

        // Session end (logoff / shutdown / restart). A modal sheet is
        // unreliable mid-teardown, so instead of prompting we VETO the session
        // end while the document is dirty and register a shutdown-block reason
        // — Windows then shows "Magerie is preventing you from signing out"
        // with our reason string. The user returns to the app, saves or
        // discards, and the block clears on the next query / WM_ENDSESSION.
        // Product call (#331 open-Q3): block (protect data) over allow-and-lose
        // or silent-autosave. Clean / already-confirmed / no-app: allow it.
        case WM_QUERYENDSESSION: {
            if (g_closeConfirmed || !g_documentDirty || !app ||
                g_testConfig.testMode) {
                if (g_shutdownBlocked) {
                    ::ShutdownBlockReasonDestroy(hwnd);
                    g_shutdownBlocked = false;
                }
                return Handled(out, TRUE);  // OK to end the session.
            }
            if (!g_shutdownBlocked) {
                g_shutdownBlocked =
                    ::ShutdownBlockReasonCreate(hwnd, L"You have unsaved changes.") != 0;
            }
            return Handled(out, FALSE);  // Veto: keep the session alive so work isn't lost.
        }

        // The session-end decision was made (ours or another app's veto). Drop
        // any block we registered. If wParam (bEnding) is TRUE the process is
        // about to be killed; nothing else to do here — WM_DESTROY follows.
        case WM_ENDSESSION: {
            if (g_shutdownBlocked) {
                ::ShutdownBlockReasonDestroy(hwnd);
                g_shutdownBlocked = false;
            }
            return Handled(out, 0);
        }

        case WM_TIMER: {
            if (wParam == kClosePromptServiceTimer) {
                if (g_closePromptOpen) ServiceUnderClosePrompt(app);
                return Handled(out, 0);
            }
            // A test's prompt that nothing answered: Cancel (#711).
            if (wParam != kClosePromptSafetyTimer) return false;
            ::KillTimer(hwnd, kClosePromptSafetyTimer);
            PressClosePromptButton(hwnd, IDCANCEL);
            return Handled(out, 0);
        }

        default:
            return false;
    }
}

void RequestClose(HWND hwnd, std::function<void(bool)> done) {
    g_closeAsked.push_back(std::move(done));
    if (g_documentDirty && !g_testConfig.testMode) {   // the question must be seen
        if (::IsIconic(hwnd)) ::ShowWindow(hwnd, SW_RESTORE);
        ::SetForegroundWindow(hwnd);
    }
    ::PostMessageW(hwnd, WM_CLOSE, 0, 0);
}

bool ClosePromptOpen() { return g_closePromptOpen; }

bool CloseWithoutPrompt(HWND hwnd) {
    if (!hwnd || g_closePromptOpen || g_closeSaveInFlight) return false;
    g_closeConfirmed = true;
    return ::PostMessageW(hwnd, WM_CLOSE, 0, 0) != 0;
}

bool AnswerClosePrompt(HWND hwnd, const std::string& answer) {
    const int id = answer == "save" ? IDYES : answer == "dontSave" ? IDNO : answer == "cancel" ? IDCANCEL : 0;
    return id != 0 && PressClosePromptButton(hwnd, id);
}

void ArmClosePromptForTests() { g_closePromptArmedForTests = true; }

std::string TakeClosePromptChoiceForTests() {
    std::string choice = std::move(g_closePromptChoiceForTests);
    g_closePromptChoiceForTests.clear();
    return choice;
}

void ConnectCloseFlowToApp(App* app) {
    // Document-modified tracking for the save-on-close prompt (#330 / #331).
    // JS drives this via magerie.document.setDirty (useDocumentLifecycle.ts)
    // -> App::SetDocumentEdited -> here. macOS routes the same signal into
    // NSDocument's change count (MagerieWindowController.mm:63); Windows has no
    // NSDocument, so we cache the bit in g_documentDirty for the WM_CLOSE /
    // WM_QUERYENDSESSION handlers to read. Confirmed (#331 open-Q1) that no
    // other Windows consumer wires this callback — safe to set, not chain.
    app->SetDocumentEditedCallback([](bool edited) {
        g_documentDirty = edited;
    });
}

} // namespace magerie
