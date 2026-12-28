#pragma once

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <cstdint>
#include <memory>

namespace magerie {

class App;

// Display name for window chrome: the taskbar and Alt-Tab. The window class
// name is an internal registration key, not user-visible. Magerie.rc.in carries
// the same name into file properties (MAGERIE_APP_NAME in CMakeLists.txt).
inline constexpr const wchar_t* kAppNameW = L"Magerie";
// The main window's class: how one Magerie finds another's (WindowsInstances).
inline constexpr const wchar_t* kMainWindowClass = L"MagerieWindowClass";

// The main window: captionless by default (the Mac's full-size content view),
// JS-drawn titlebar and buttons; DPI icons; Win 11 round corners; Explorer drops.

// Class registered for proc, window created hidden. nullptr on failure.
HWND CreateMainWindow(HINSTANCE hInstance, WNDPROC proc);
// Logical kDefaultClientWidth x kDefaultClientHeight at the window's own DPI:
// exact under --test, else fitted to the monitor's work area and centred.
void FitMainWindow(HWND hwnd);
// Test only: show (1) or hide (0) the test window, or only read (-1)
// (App::TestWindow); false outside --test. And its tally, printed at exit by
// any placed run (--test, or a dev build's run naming MAGERIE_TEST_WINDOW).
struct TestWindowState;
bool TestWindowRequest(HWND hwnd, int show, TestWindowState* out);
// Main thread. Windows Graphics Capture refuses a no-activate or a tool window
// (CreateForWindow: E_INVALIDARG, #1467), and a test window is both (#1432).
// Both are off while this is held. An item made meanwhile captures on after they
// are back, but only if they are back before StartCapture: a style change then
// closes it. Null for any other window.
std::shared_ptr<void> LetTestWindowBeCaptured(HWND hwnd);
void PrintTestWindowStats();
// A placed run only, after each present (#1305): at the first, how much of
// the window is on a screen with no window above it (test.ps1 fails a run
// that chose "visible" when it is short of all of it); at the 120th, as
// context, whether DXGI's frame statistics are live (statsLive, lag:
// D2DRenderer::FrameStatisticsLive). One [test-window] line each.
bool TestWindowShownCheckDue(uint64_t presents);
void NoteTestWindowShown(HWND hwnd, uint64_t presents, bool statsLive, int lag);
// A placed run only, from WM_ACTIVATE: the window became the foreground window
// (the keyboard of whoever is at the machine now types into it). Counted, and
// while it is hidden the foreground goes straight back to the window it came from
// (closed since: the topmost window another process shows, else the desktop's).
void NoteTestWindowActivated(HWND hwnd, WPARAM wParam, LPARAM lParam);
// Test only (App::ForegroundHandBackForTests): the window that hand-back would
// choose now, after the tracking change `track` names; false outside --test.
struct ForegroundHandBack;
bool ForegroundHandBackRequest(const char* track, ForegroundHandBack* out);
// The process ForegroundHandBackRequest("siblings") starts (the exe with
// kSiblingTestWindowArg): a shown, cloaked top-level window, as a sibling
// shard's test window is. Writes its HWND to stdout as a decimal line, then
// pumps messages until it is ended (a kill-on-close job) or 60 s pass.
inline constexpr const wchar_t* kSiblingTestWindowArg = L"--test-sibling-window";
int RunSiblingTestWindow(HINSTANCE hInstance);
// Client area to logicalW x logicalH at the window's DPI; position kept.
void SizeMainWindowClient(HWND hwnd, int logicalW, int logicalH);

// NCCALCSIZE, NCHITTEST (custom chrome), DPICHANGED, DROPFILES, SETCURSOR.
// true: handled, answer in *out; false: DefWindowProc.
bool HandleWindowMessage(HWND hwnd, App* app, UINT msg, WPARAM wParam, LPARAM lParam, LRESULT* out);

// App's window hooks: titlebar mode, minimize / maximize / close, the custom
// cursor and cursor style, the cursor probe for tests.
void ConnectWindowToApp(HWND hwnd, App* app);
// After App::Shutdown, before App goes: cursor hooks off, custom cursor freed.
void DisconnectWindowFromApp();

} // namespace magerie
