#include "platform/windows/WindowsWindow.h"
#include "os/WinString.h"

#include "platform/windows/WindowsCursorImages.h"
#include "platform/windows/WindowsFrameLoop.h"
#include "platform/windows/WindowsPointer.h"
#include "platform/windows/WindowsWindowVideo.h"
#include "platform/windows/resource.h"
#include "app/App.h"
#include "runtime/TestConfig.h"

#include <windowsx.h>
#include <shellapi.h>
#include <dwmapi.h>      // DwmSetWindowAttribute (Win 11 rounded corners)

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

namespace magerie {

static App* g_app = nullptr;      // ConnectWindowToApp
static HWND g_hwnd = nullptr;

static bool Handled(LRESULT* out, LRESULT value) {
    *out = value;
    return true;
}

// Cached custom cursor (hardware brush ring). Set via `magerie.setCustomCursor`
// from JS (BrushCursor.tsx generates an RGBA ring per brush diameter), cleared
// via `magerie.clearCustomCursor`. WM_SETCURSOR prefers this over IDC_ARROW
// whenever `App::HasCustomCursor()` is true AND no per-element cursor style
// is active. Mirrors `_customCursor` on `MagerieWindow` (Window.mm:199-238).
static HCURSOR g_customCursor = nullptr;

// Chrome mode. `true` = captionless / JS-drawn titlebar (matches the macOS
// NSWindowStyleMaskFullSizeContentView default); `false` = standard
// WS_OVERLAPPEDWINDOW chrome with the OS-drawn caption. JS toggles this via
// App::SetNativeTitlebar (`magerie.setNativeTitlebar(useNative)`); the
// WM_NCCALCSIZE / WM_NCHITTEST handlers below branch on it.
//
// Defaults to `true` to match the Mac sibling (Window.mm:67-130 — Mac
// creates the window with NSWindowStyleMaskFullSizeContentView always,
// then JS opts examples *into* native chrome via
// `createApp({ nativeTitlebar: true })`). TitleBar.tsx renders the
// Windows min/max/close buttons in the reserved 140px region, calling
// into `magerie.window.{minimize,maximize,close}` which post
// SC_MINIMIZE / SC_MAXIMIZE-or-SC_RESTORE / SC_CLOSE on the HWND.
static bool g_useCustomChrome = true;

// Pixel width of the resize border on captionless windows. 8px is wide
// enough to grab reliably on a high-DPI display and matches the Windows
// system metric (`SM_CXSIZEFRAME` + `SM_CXPADDEDBORDER` ~= 8 at 100% DPI).
static constexpr int kResizeBorderPx = 8;

// Under `--test` the window's logical client area is exactly the shared
// default (kDefaultClientWidth x kDefaultClientHeight in core/app/App.h,
// 1280x800), the Mac's contentRect too. The shipping window opens at the same
// size, fitted to the monitor's work area (see the sizing block after
// CreateWindowEx); until the architecture review of 2026-10-06 it opened at
// 800x600 plus the chrome WM_NCCALCSIZE promotes into the client area,
// 813x635 logical.
//
// The suite is one suite running on two platforms, and most boards in it are
// authored and first verified on the Mac. Windows used to give those boards
// 813x635 - 800x600 plus the chrome that WM_NCCALCSIZE promotes into the
// client area - which is 467 logical px narrower, and a test that puts a
// click target past the right edge fails in a way that reads like a product
// bug: `hitTestAt` returns null there, not the element and not even the root,
// so the injected pointer lands on nothing and the assertion that follows
// fires far from the cause. Two suites on the signal branch hit exactly that
// (`signal-export-badge`, `timeline-drop-ghost-regression`) before this
// existed. Equal geometry is cheaper than finding it again per board.
static constexpr int kTestClientWidth  = kDefaultClientWidth;
static constexpr int kTestClientHeight = kDefaultClientHeight;

// DPI-scaled window icons applied per-window via WM_SETICON (see
// UpdateWindowIcons). Owned here, so the prior pair is destroyed before
// replacement on a DPI change.
static HICON g_iconBig = nullptr;
static HICON g_iconSmall = nullptr;

// Set DPI-correct window icons via WM_SETICON. The class icons
// (wc.hIcon/hIconSm) are only a static 96-DPI baseline; without this the
// shell upscales the 32px class icon on a hi-DPI display instead of
// downscaling the authored 128/256 frames sitting in the .ico. Loaded at
// the window's current-DPI metric size and re-applied on WM_DPICHANGED.
static void UpdateWindowIcons(HWND hwnd) {
    HINSTANCE hInstance = reinterpret_cast<HINSTANCE>(GetWindowLongPtrW(hwnd, GWLP_HINSTANCE));
    UINT dpi = GetDpiForWindow(hwnd);
    int bigSize = GetSystemMetricsForDpi(SM_CXICON, dpi);
    int smallSize = GetSystemMetricsForDpi(SM_CXSMICON, dpi);
    HICON newBig = static_cast<HICON>(LoadImageW(hInstance, MAKEINTRESOURCEW(IDI_APPICON),
                                                 IMAGE_ICON, bigSize, bigSize, 0));
    HICON newSmall = static_cast<HICON>(LoadImageW(hInstance, MAKEINTRESOURCEW(IDI_APPICON),
                                                   IMAGE_ICON, smallSize, smallSize, 0));
    if (newBig) {
        SendMessageW(hwnd, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(newBig));
        if (g_iconBig) DestroyIcon(g_iconBig);
        g_iconBig = newBig;
    }
    if (newSmall) {
        SendMessageW(hwnd, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(newSmall));
        if (g_iconSmall) DestroyIcon(g_iconSmall);
        g_iconSmall = newSmall;
    }
}

// Resolve the OS cursor that should be shown right now, given the app's
// cursor override, cached custom cursor and hover style, in that order (the
// Mac's SetCursorChangeCallback order). Single source of truth so
// `WM_SETCURSOR` and the App-side cursor-change / custom-cursor callbacks
// land on the same HCURSOR. Returns `nullptr` for the "none" style (which
// `SetCursor(nullptr)` interprets as "hide").
//
// The override comes first: it is how JS asks for the crosshair under a 4 px
// brush, beside the large in-frame ring and during a stroke. Reading only the
// hover style here (until #911) dropped every override, so those showed the
// arrow (#127's second half).
static HCURSOR ResolveCursorForCurrentState() {
    if (!g_app) return LoadCursor(nullptr, IDC_ARROW);
    const std::string& cursorStyle = g_app->GetCursorOverride().empty()
        ? g_app->GetCurrentCursorStyle()
        : g_app->GetCursorOverride();

    if (cursorStyle.empty() || cursorStyle == "default") {
        if (g_customCursor && g_app->HasCustomCursor()) return g_customCursor;
        return LoadCursor(nullptr, IDC_ARROW);
    }
    if (cursorStyle == "none") return nullptr;

    return LoadCursor(nullptr, CursorIdForStyle(cursorStyle));
}

// TEST ONLY (#911): the style name of a resolved cursor, for
// _cursorStateForTests. "custom" is the brush ring (or any setCustomCursor).
static std::string CursorNameForTests(HCURSOR h) {
    if (!h) return "none";
    if (h == g_customCursor) return "custom";
    static const struct { LPCTSTR id; const char* name; } kNames[] = {
        {IDC_ARROW, "arrow"}, {IDC_CROSS, "crosshair"}, {IDC_HAND, "pointer"},
        {IDC_IBEAM, "text"}, {IDC_SIZEALL, "move"}, {IDC_NO, "not-allowed"},
        {IDC_SIZEWE, "ew-resize"}, {IDC_SIZENS, "ns-resize"}, {IDC_WAIT, "wait"},
        {IDC_HELP, "help"},
    };
    for (const auto& n : kNames) {
        if (h == LoadCursor(nullptr, n.id)) return n.name;
    }
    return "other";
}

// Apply the resolved cursor only if the mouse is currently inside our
// HWND. Outside the window the next `WM_SETCURSOR` (when the mouse
// re-enters) re-resolves anyway, and calling `SetCursor` while the
// pointer is over another window would stomp that window's cursor.
// Mirrors Mac's `applyResolvedCursor:` shape.
static void ApplyCursorIfOverWindow() {
    if (!g_hwnd) return;
    POINT pt;
    if (!GetCursorPos(&pt) || WindowFromPoint(pt) != g_hwnd) return;
    SetCursor(ResolveCursorForCurrentState());
}

// Build an HCURSOR from an RGBA (straight-alpha, top-row-first) pixel buffer.
// Mirrors MagerieWindow's SetCustomCursorCallback on macOS (NSBitmapImageRep →
// NSImage → NSCursor) using the Win32 equivalent (32 bpp DIB section + dummy
// AND mask → CreateIconIndirect with fIcon=FALSE). The 32 bpp colour bitmap
// carries the alpha channel natively; the AND mask only matters for non-
// premultiplied modes where the cursor wants to XOR underneath pixels (we
// don't — alpha does the compositing). Returns nullptr on any allocation
// failure; caller is responsible for `DestroyCursor` on the returned handle.
static HCURSOR CreateCursorFromRGBA(const uint8_t* rgba, int width, int height,
                                     int hotspotX, int hotspotY) {
    if (!rgba || width <= 0 || height <= 0) return nullptr;

    BITMAPV5HEADER bi = {};
    bi.bV5Size = sizeof(BITMAPV5HEADER);
    bi.bV5Width = width;
    bi.bV5Height = -height;  // negative = top-down
    bi.bV5Planes = 1;
    bi.bV5BitCount = 32;
    bi.bV5Compression = BI_BITFIELDS;
    bi.bV5RedMask   = 0x00FF0000;
    bi.bV5GreenMask = 0x0000FF00;
    bi.bV5BlueMask  = 0x000000FF;
    bi.bV5AlphaMask = 0xFF000000;

    HDC hdc = GetDC(nullptr);
    if (!hdc) return nullptr;
    void* pixels = nullptr;
    HBITMAP hbmpColor = CreateDIBSection(hdc,
        reinterpret_cast<BITMAPINFO*>(&bi),
        DIB_RGB_COLORS, &pixels, nullptr, 0);
    ReleaseDC(nullptr, hdc);
    if (!hbmpColor || !pixels) {
        if (hbmpColor) DeleteObject(hbmpColor);
        return nullptr;
    }

    // RGBA (R, G, B, A) → DIB BGRA (B, G, R, A). The DIB layout under
    // BI_BITFIELDS + the masks above stores byte-0 = blue, byte-1 = green,
    // byte-2 = red, byte-3 = alpha (little-endian read of the 0xAARRGGBB
    // pixel value).
    uint8_t* dst = static_cast<uint8_t*>(pixels);
    const size_t n = static_cast<size_t>(width) * static_cast<size_t>(height);
    for (size_t i = 0; i < n; ++i) {
        dst[i*4 + 0] = rgba[i*4 + 2];  // B
        dst[i*4 + 1] = rgba[i*4 + 1];  // G
        dst[i*4 + 2] = rgba[i*4 + 0];  // R
        dst[i*4 + 3] = rgba[i*4 + 3];  // A
    }

    // Dummy AND mask — must be present even for alpha-cursors. All-zero
    // bits mean "use the colour bitmap straight through"; the alpha channel
    // then handles transparent edges. Zeroed here: CreateBitmap with no bits
    // leaves them undefined. Rows are WORD-aligned at 1 bpp.
    const size_t maskStride = ((static_cast<size_t>(width) + 15) / 16) * 2;
    std::vector<uint8_t> maskBits(maskStride * static_cast<size_t>(height), 0);
    HBITMAP hbmpMask = CreateBitmap(width, height, 1, 1, maskBits.data());
    if (!hbmpMask) {
        DeleteObject(hbmpColor);
        return nullptr;
    }

    ICONINFO iconInfo = {};
    iconInfo.fIcon = FALSE;  // cursor, not icon
    iconInfo.xHotspot = static_cast<DWORD>(std::max(0, hotspotX));
    iconInfo.yHotspot = static_cast<DWORD>(std::max(0, hotspotY));
    iconInfo.hbmMask = hbmpMask;
    iconInfo.hbmColor = hbmpColor;

    HCURSOR cursor = reinterpret_cast<HCURSOR>(CreateIconIndirect(&iconInfo));

    // CreateIconIndirect duplicates the bitmaps internally; safe to free
    // ours now (the cursor keeps its own copies).
    DeleteObject(hbmpMask);
    DeleteObject(hbmpColor);
    return cursor;
}

// A test window's extended styles: no activation, no taskbar button (KeepOutOfForeground).
constexpr LONG_PTR kOutOfForeground = WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;

HWND CreateMainWindow(HINSTANCE hInstance, WNDPROC proc) {
    // Register window class
    WNDCLASSEX wc = {};
    wc.cbSize = sizeof(WNDCLASSEX);
    wc.style = CS_HREDRAW | CS_VREDRAW;
    wc.lpfnWndProc = proc;
    wc.hInstance = hInstance;
    wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
    // Baseline class icon embedded via Magerie.rc (also what Explorer reads
    // off the .exe). Loaded at the static 96-DPI metric size; the DPI-correct
    // taskbar / Alt-Tab / system-menu icons are set per-window via WM_SETICON
    // in UpdateWindowIcons once the HWND exists. LR_SHARED: the class owns
    // these for the process lifetime, so no DestroyIcon.
    wc.hIcon = static_cast<HICON>(LoadImageW(hInstance, MAKEINTRESOURCEW(IDI_APPICON), IMAGE_ICON,
                                             GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON),
                                             LR_SHARED));
    wc.hIconSm = static_cast<HICON>(LoadImageW(hInstance, MAKEINTRESOURCEW(IDI_APPICON), IMAGE_ICON,
                                               GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON),
                                               LR_SHARED));
    wc.lpszClassName = kMainWindowClass;

    if (!RegisterClassEx(&wc)) return nullptr;

    // Calculate window size for desired client area (in logical pixels). A
    // first guess at the SYSTEM DPI; FitMainWindow corrects it
    // to the window's own DPI and the monitor's work area.
    int clientWidth = kDefaultClientWidth;
    int clientHeight = kDefaultClientHeight;

    // Get DPI for the primary monitor to scale initial window size
    HDC hdc = GetDC(nullptr);
    int dpi = GetDeviceCaps(hdc, LOGPIXELSX);
    ReleaseDC(nullptr, hdc);
    float dpiScale = dpi / 96.0f;

    // Scale to physical pixels for DPI-aware window creation
    RECT windowRect = {0, 0, static_cast<LONG>(clientWidth * dpiScale), static_cast<LONG>(clientHeight * dpiScale)};
    AdjustWindowRectExForDpi(&windowRect, WS_OVERLAPPEDWINDOW, FALSE, 0, dpi);

    // Create window. A --test one as a no-activate tool window from the start
    // (KeepOutOfForeground): it never has a taskbar button, even for a moment.
    HWND hwnd = CreateWindowEx(
        g_testConfig.testMode ? kOutOfForeground : 0,
        kMainWindowClass,
        kAppNameW,
        WS_OVERLAPPEDWINDOW,
        CW_USEDEFAULT, CW_USEDEFAULT,
        windowRect.right - windowRect.left,
        windowRect.bottom - windowRect.top,
        nullptr,
        nullptr,
        hInstance,
        nullptr
    );

    if (!hwnd) return nullptr;

    // Apply DPI-correct taskbar / Alt-Tab icons now that the HWND exists (the
    // class icon is only a 96-DPI baseline). Refreshed on WM_DPICHANGED.
    UpdateWindowIcons(hwnd);

    // Win 11 (Build 22000+) rounded window corners. DWM applies this at the
    // compositor level on the window's outer rect, so it composes correctly
    // with our custom chrome (WM_NCCALCSIZE returning 0) and survives DPI
    // changes / maximize / snap-layout without any cooperation from our
    // paint loop. The call returns E_INVALIDARG on Win 10 and earlier;
    // sharp corners are the platform-native look there, so we ignore the
    // HRESULT and let the no-op stand. Constants are #ifndef'd for portability
    // across older SDKs (DWMWCP_ROUND was added in the Windows 11 SDK,
    // 10.0.22000 — Microsoft uses the "10.0" prefix even though it's the
    // first SDK shipped alongside Windows 11).
#ifndef DWMWA_WINDOW_CORNER_PREFERENCE
#define DWMWA_WINDOW_CORNER_PREFERENCE 33
#endif
#ifndef DWMWCP_ROUND
#define DWMWCP_ROUND 2
#endif
    {
        DWORD cornerPref = DWMWCP_ROUND;
        ::DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE,
                                &cornerPref, sizeof(cornerPref));
    }

    // Accept files dropped from Explorer (WM_DROPFILES). The Mac side
    // registers NSPasteboardTypeFileURL on the NSWindow + MetalView for the
    // same effect (Window.mm:262, MetalView.mm:126-130). This unblocks the
    // "drop an image to start painting" onboarding flow.
    ::DragAcceptFiles(hwnd, TRUE);
    return hwnd;
}

// Make the LOGICAL client area kDefaultClientWidth x kDefaultClientHeight
// (App.h), the Mac's first-launch content size. Measured rather than
// computed up front, because the two terms the arithmetic would need are
// both unknown here: with custom chrome the non-client area is zero
// (WM_NCCALCSIZE returns 0 and the whole window rect becomes client),
// without it it is not, and the window's per-monitor DPI can differ from
// the system DPI the CreateMainWindow math used. Take the delta from
// the window as it actually came out, then correct it. WinMain's #490 block
// reads the result and is what tells JS the size.
//
// Test mode pins the size exactly (test-viewport-parity). The shipping
// window is fitted to the work area of its monitor and centred there: at
// 150 % a 1080p screen is 1280x~700 logical, and a window taller than the
// screen would put its bottom edge out of reach, which the Mac avoids by
// constraining the frame to the screen. The window is not shown yet, so
// nothing visibly jumps.
void SizeMainWindowClient(HWND hwnd, int logicalW, int logicalH) {
    RECT cr, wr;
    ::GetClientRect(hwnd, &cr);
    ::GetWindowRect(hwnd, &wr);
    const UINT wdpi  = ::GetDpiForWindow(hwnd);
    const float scale = wdpi > 0 ? wdpi / 96.0f : 1.0f;
    const int ncW = (wr.right - wr.left) - cr.right;   // physical, 0 under custom chrome
    const int ncH = (wr.bottom - wr.top) - cr.bottom;
    ::SetWindowPos(hwnd, nullptr, 0, 0,
                   static_cast<int>(logicalW * scale) + ncW,
                   static_cast<int>(logicalH * scale) + ncH,
                   SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
}

// The test window stays off the desktop (lane rework): hidden from the
// compositor by default, so a run shows nothing on the person's screen; a
// test that needs it seen shows it (TestWindowRequest, needsVisibleWindow).
// MAGERIE_TEST_WINDOW chooses instead: "visible", "cloak", or "offscreen"
// (past the virtual desktop's right edge). The hidden window composes and
// presents as a shown one does (no occluded Presents, the same pacing:
// measured 2 Nov 2026), and PrintWindow still captures it.
//
// A dev build's normal run that names a placement is placed the same way:
// the golden path's launches (scripts/golden-path.mjs names it), which the
// person at the machine never needs to see. There the app's own dialogs
// (MessageBoxW: the quit prompt, Missing Media) are hidden too, each as it
// is made (HideDialogs). Unnamed, a normal run is never placed.
namespace {
struct TestWindow {
    HWND hwnd = nullptr;
    bool placed = false;
    bool hidden = false;
    bool forced = false;
    int shows = 0;
    double shownMs = 0;
    double shownAt = 0;      // NowMs() when shown, 0 while hidden
    int activations = 0;
    int foregroundTakes = 0;
    double takenAt = 0;      // NowMs() at the last take
} g_testWindow;

// QPC, in ms: a show can last less than GetTickCount64's ~16 ms tick.
double NowMs() {
    LARGE_INTEGER f, t;
    QueryPerformanceFrequency(&f);
    QueryPerformanceCounter(&t);
    return (double)t.QuadPart * 1000.0 / (double)f.QuadPart;
}

// A test window out of the person's way (#1432): a no-activate tool window
// has no taskbar button and is never the window Windows brings forward when
// the person's front window closes or minimizes (1 Dec 2026, 03:04: a cloaked
// run's window took the person's keyboard so, with no test input). Every --test
// window, shown or not (created so); a placed normal run's while hidden.
void KeepOutOfForeground(HWND hwnd) {
    const bool keep = g_testConfig.testMode || g_testWindow.hidden;
    const LONG_PTR ex = ::GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    const LONG_PTR want = keep ? (ex | kOutOfForeground) & ~static_cast<LONG_PTR>(WS_EX_APPWINDOW) : ex & ~static_cast<LONG_PTR>(kOutOfForeground);
    if (want == ex) return;
    ::SetWindowLongPtrW(hwnd, GWL_EXSTYLE, want);
    ::SetWindowPos(hwnd, nullptr, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
}

// A window that keeps out of the foreground now (KeepOutOfForeground).
bool IsOutOfForeground(HWND hwnd) {
    return (::GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & kOutOfForeground) != 0;
}

void SetCloaked(HWND hwnd, bool cloak) {
    const BOOL v = cloak ? TRUE : FALSE;
    ::DwmSetWindowAttribute(hwnd, DWMWA_CLOAK, &v, sizeof(v));
    g_testWindow.hidden = cloak;
}

// Every --test run, and a dev build's normal run that names a placement.
bool PlacesWindow() {
    if (g_testConfig.testMode) return true;
    static const bool named = [] {
        const char* env = std::getenv("MAGERIE_TEST_WINDOW");
        return env && env[0] && IsDevBuild();
    }();
    return named;
}

void MoveOffscreen(HWND hwnd) {
    const int right = ::GetSystemMetrics(SM_XVIRTUALSCREEN) + ::GetSystemMetrics(SM_CXVIRTUALSCREEN);
    ::SetWindowPos(hwnd, nullptr, right + 200, ::GetSystemMetrics(SM_YVIRTUALSCREEN), 0, 0,
                   SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
}

// A dialog box of this process (#32770: a MessageBoxW, on whichever thread
// shows it), hidden as it is made (cloak) or as it shows (offscreen: a
// MessageBox centres itself before it shows). In context, so the callback
// runs on the dialog's own thread before anything draws it. Its buttons still
// take BM_CLICK, which is how the golden path answers them.
bool g_cloakDialogs = false;
std::atomic<int> g_dialogsHidden{0};   // bumped on the dialog's thread

void CALLBACK OnDialogEvent(HWINEVENTHOOK, DWORD event, HWND hwnd, LONG idObject, LONG idChild, DWORD, DWORD) {
    if (idObject != OBJID_WINDOW || idChild != CHILDID_SELF || !hwnd) return;
    if (::GetWindowLongPtrW(hwnd, GWL_STYLE) & WS_CHILD) return;
    wchar_t cls[16] = {};
    if (::GetClassNameW(hwnd, cls, 16) == 0 || wcscmp(cls, L"#32770") != 0) return;
    if (g_cloakDialogs && event == EVENT_OBJECT_CREATE) {
        const BOOL v = TRUE;
        if (SUCCEEDED(::DwmSetWindowAttribute(hwnd, DWMWA_CLOAK, &v, sizeof(v)))) g_dialogsHidden++;
    } else if (!g_cloakDialogs && event == EVENT_OBJECT_SHOW) {
        MoveOffscreen(hwnd);
        g_dialogsHidden++;
    }
}

void HideDialogs(bool cloak) {
    g_cloakDialogs = cloak;
    const DWORD self = ::GetCurrentProcessId();
    const HWINEVENTHOOK hook = ::SetWinEventHook(EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, ::GetModuleHandleW(nullptr),
                                                 OnDialogEvent, self, 0, WINEVENT_INCONTEXT);
    if (!hook) fprintf(stderr, "[test-window] dialogs: no event hook (error %lu), so they show\n", ::GetLastError());
}

void TrackForeignForeground();

void PlaceTestWindow(HWND hwnd) {
    if (g_testWindow.placed) return;
    g_testWindow.placed = true;
    g_testWindow.hwnd = hwnd;
    TrackForeignForeground();
    const char* env = std::getenv("MAGERIE_TEST_WINDOW");
    const std::string mode = env && env[0] ? env : "cloak";
    g_testWindow.forced = env && env[0];
    if (mode == "cloak") {
        SetCloaked(hwnd, true);
    } else if (mode == "offscreen") {
        MoveOffscreen(hwnd);
        g_testWindow.hidden = true;
    }
    KeepOutOfForeground(hwnd);
    // --test shows no dialog (WindowsDialogProvider, WindowsCloseFlow).
    if (!g_testConfig.testMode && g_testWindow.hidden) HideDialogs(mode == "cloak");
    fprintf(stderr, "[test-window] %s%s\n", mode.c_str(), g_testWindow.forced ? " (MAGERIE_TEST_WINDOW)" : "");
}

// How the window stands at the run's end: our own cloak, the shell's (another
// virtual desktop), minimized, past the desktop's edge, or shown.
const char* WindowStateAtEnd() {
    const HWND hwnd = g_testWindow.hwnd;
    if (!hwnd || !::IsWindow(hwnd)) return "gone";
    DWORD cloaked = 0;
    if (SUCCEEDED(::DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked) {
        return (cloaked & DWM_CLOAKED_APP) ? "cloaked" : "cloaked by the shell";
    }
    if (::IsIconic(hwnd)) return "minimized";
    return g_testWindow.hidden ? "offscreen" : "shown";
}

// The run's timer footing (#1292). Since Windows 11 a process whose windows
// are all cloaked or minimized loses its 1 ms timer request (timeBeginPeriod,
// WinMain.cpp) about 9 s in, measured 18 Nov 2026, so its Sleep(1) and its
// timed waits take about 15.6 ms. A timing figure from a hidden test window
// then describes a throttled process: this line says which one a run was.
// A 200 ms Sleep(1) sample reads it (about 1-2 ms each when honoured). Only
// under --test: a golden set quits about 40 launches, so they print the
// window's state alone.
void PrintTimerFooting() {
    const char* state = WindowStateAtEnd();
    if (!g_testConfig.testMode) {
        fprintf(stderr, "[test-window] at the end: %s (no timer sample outside --test)\n", state);
        return;
    }
    const double start = NowMs();
    int sleeps = 0;
    while (NowMs() - start < 200.0) {
        ::Sleep(1);
        ++sleeps;
    }
    const double each = (NowMs() - start) / sleeps;
    fprintf(stderr, "[test-window] at the end: %s; Sleep(1) %.1f ms each over 200 ms: the 1 ms timer %s honoured (#1292)\n",
            state, each, each < 4.0 ? "is" : "is not");
}
}  // namespace

bool TestWindowRequest(HWND hwnd, int show, TestWindowState* out) {
    if (!hwnd || !g_testConfig.testMode) return false;
    // A run that chose its placement keeps it: a show or hide only counts.
    if (show >= 0 && !g_testWindow.forced) {
        if (show == 1 && g_testWindow.hidden) {
            SetCloaked(hwnd, false);
            g_testWindow.shows++;
            g_testWindow.shownAt = NowMs();
        } else if (show == 0 && !g_testWindow.hidden) {
            SetCloaked(hwnd, true);
            if (g_testWindow.shownAt) g_testWindow.shownMs += NowMs() - g_testWindow.shownAt;
            g_testWindow.shownAt = 0;
        }
    }
    if (out) {
        out->hidden = g_testWindow.hidden;
        out->forced = g_testWindow.forced;
        out->shows = g_testWindow.shows;
        out->shownMs = g_testWindow.shownMs + (g_testWindow.shownAt ? NowMs() - g_testWindow.shownAt : 0.0);
        out->activations = g_testWindow.activations;
        out->foregroundTakes = g_testWindow.foregroundTakes;
        out->foreground = ::GetForegroundWindow() == hwnd;
        const LONG_PTR ex = ::GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        out->noActivate = (ex & WS_EX_NOACTIVATE) != 0;
        out->taskbar = (ex & WS_EX_APPWINDOW) != 0 || (ex & WS_EX_TOOLWINDOW) == 0;
    }
    return true;
}

std::shared_ptr<void> LetTestWindowBeCaptured(HWND hwnd) {
    if (!hwnd || !PlacesWindow() || !IsOutOfForeground(hwnd)) return nullptr;
    ::SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ::GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & ~kOutOfForeground);
    return std::shared_ptr<void>(hwnd, [](void* window) { KeepOutOfForeground(static_cast<HWND>(window)); });
}

// A hidden window can still be the foreground one: cloaking hides it from the
// compositor, not from the keyboard. Then the person at the machine types into
// a window they cannot see, and their keys land in the running test (m104's
// red, 3 Nov: a real key reached the board after a webvideo fullscreen
// Escape). A test's press on a WebView2 player does it: SendMouseInput has the
// view SetFocus this window, which activates it (the person's own press finds
// the window in front already). So a take is counted and, while the window is
// hidden, the foreground goes straight back. WM_ACTIVATE names the window it
// came from only within this thread, so the last foreground window of another
// process is tracked (an out-of-context WinEvent hook: nothing loads into
// other processes). A test's own WM_ACTIVATE (SetOSFocusSenderForTests) is a
// message only: the window is not the foreground one then, so it is not counted.
namespace {
HWND g_lastForeignForeground = nullptr;

// Another process's window, alive: the pid, else 0.
DWORD ForeignPid(HWND hwnd) {
    DWORD pid = 0;
    if (hwnd && ::IsWindow(hwnd)) ::GetWindowThreadProcessId(hwnd, &pid);
    return pid == ::GetCurrentProcessId() ? 0 : pid;
}

// On the screen of whoever is at the machine: shown and not cloaked. A
// sibling shard's test window is shown but cloaked (#1137), as are a
// suspended Store app's frame and a window on another virtual desktop.
bool PersonCanSee(HWND hwnd) {
    if (!::IsWindowVisible(hwnd)) return false;
    DWORD cloaked = 0;
    return !(SUCCEEDED(::DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked);
}

// Only a foreground window the person can see is tracked. #1137 (pm215, 6
// Nov): with every other process's tracked, a 4-shard full had each shard's
// hidden window hand the foreground to a sibling shard's hidden one, which
// handed it straight back, 217 times, and the person typing at the PC typed
// into test windows. A hidden window in front keeps the one tracked before.
void CALLBACK OnForegroundChanged(HWINEVENTHOOK, DWORD, HWND hwnd, LONG idObject, LONG, DWORD, DWORD) {
    if (idObject == OBJID_WINDOW && hwnd && PersonCanSee(hwnd)) g_lastForeignForeground = hwnd;
}

void TrackForeignForeground() {
    static bool hooked = false;
    if (hooked || !PlacesWindow()) return;
    hooked = true;
    const HWND fg = ::GetForegroundWindow();
    if (ForeignPid(fg) && PersonCanSee(fg)) g_lastForeignForeground = fg;
    ::SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, nullptr, OnForegroundChanged, 0, 0,
                      WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
}

struct HandBackTarget {
    HWND hwnd = nullptr;
    DWORD pid = 0;
    const char* source = "none";
};

// A window Windows itself could put in front for the person: another
// process's, one the person can see, not minimized, enabled, with some size,
// and not a tool, a no-activate or a click-through overlay.
bool CanTakeForeground(HWND hwnd) {
    if (!PersonCanSee(hwnd) || ::IsIconic(hwnd) || !::IsWindowEnabled(hwnd)) return false;
    const LONG_PTR ex = ::GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    if (ex & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT)) return false;
    RECT r = {};
    return ::GetWindowRect(hwnd, &r) && r.right > r.left && r.bottom > r.top;
}

// Where a taken foreground goes back: the window it came from, while the
// person can still see it. When that one has closed since (m131, 4 Nov:
// Docker Desktop starting WSLg mid-run) or is hidden now (cloaked: tracked
// at the start of the run, or moved to another virtual desktop), the topmost
// window another process shows, as Windows picks one when the front window
// closes; then the desktop's. Never nowhere while there is a desktop, and
// never another hidden window: either leaves the keyboard of whoever is at
// the machine with a window they cannot see.
HandBackTarget ChooseHandBackTarget() {
    if (const DWORD pid = ForeignPid(g_lastForeignForeground); pid && PersonCanSee(g_lastForeignForeground))
        return { g_lastForeignForeground, pid, "tracked" };
    for (HWND w = ::GetTopWindow(nullptr); w; w = ::GetWindow(w, GW_HWNDNEXT)) {
        const DWORD pid = ForeignPid(w);
        if (pid && CanTakeForeground(w)) return { w, pid, "z-order" };
    }
    const HWND shell = ::GetShellWindow();
    if (const DWORD pid = ForeignPid(shell)) return { shell, pid, "shell" };
    return {};
}
}  // namespace

// Called back once the activation is done: inside WM_ACTIVATE the foreground
// is not this window's to give yet, and SetForegroundWindow is refused.
static void CALLBACK HandBackForeground(HWND hwnd, UINT, UINT_PTR id, DWORD) {
    ::KillTimer(hwnd, id);
    if (!g_testWindow.hidden) return;
    const double held = NowMs() - g_testWindow.takenAt;
    if (::GetForegroundWindow() != hwnd) {
        fprintf(stderr, "[test-window] took the foreground; it had moved on by itself within %.0f ms\n", held);
        return;
    }
    const HandBackTarget back = ChooseHandBackTarget();
    if (!back.hwnd) {
        fprintf(stderr, "[test-window] took the foreground; held %.0f ms, no other window to hand it back to\n", held);
        return;
    }
    const bool ok = ::SetForegroundWindow(back.hwnd) != FALSE;
    fprintf(stderr, "[test-window] took the foreground; held %.0f ms, %s pid %lu (%s)\n", held, ok ? "handed back to" : "could not hand it back to", back.pid, back.source);
}

namespace {
// Sibling processes for the "siblings" probe, each with its window, in a
// kill-on-close job: they end with the job, or with this process.
struct SiblingWindows {
    HANDLE job = nullptr;
    std::vector<PROCESS_INFORMATION> procs;
    std::vector<HWND> windows;

    ~SiblingWindows() {
        for (const PROCESS_INFORMATION& pi : procs) {
            ::TerminateProcess(pi.hProcess, 0);
            ::CloseHandle(pi.hThread);
            ::CloseHandle(pi.hProcess);
        }
        if (job) ::CloseHandle(job);
    }
};

// Starts `count` processes of this exe, each holding a shown, cloaked window,
// and waits (up to 10 s each) for each to name it. False if any did not.
bool StartSiblingWindows(int count, SiblingWindows* out) {
    out->job = ::CreateJobObjectW(nullptr, nullptr);
    if (!out->job) return false;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    ::SetInformationJobObject(out->job, JobObjectExtendedLimitInformation, &limits, sizeof(limits));
    wchar_t exe[MAX_PATH] = {};
    if (!::GetModuleFileNameW(nullptr, exe, MAX_PATH)) return false;
    for (int i = 0; i < count; i++) {
        SECURITY_ATTRIBUTES sa = { sizeof(sa), nullptr, TRUE };
        HANDLE readEnd = nullptr, writeEnd = nullptr;
        if (!::CreatePipe(&readEnd, &writeEnd, &sa, 0)) return false;
        ::SetHandleInformation(readEnd, HANDLE_FLAG_INHERIT, 0);
        STARTUPINFOW si = { sizeof(si) };
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdOutput = writeEnd;
        si.hStdError = writeEnd;
        si.hStdInput = nullptr;
        std::wstring cmd = L"\"" + std::wstring(exe) + L"\" " + kSiblingTestWindowArg;
        PROCESS_INFORMATION pi = {};
        const bool started = ::CreateProcessW(exe, cmd.data(), nullptr, nullptr, TRUE, CREATE_SUSPENDED,
                                              nullptr, nullptr, &si, &pi) != FALSE;
        ::CloseHandle(writeEnd);
        if (!started) {
            ::CloseHandle(readEnd);
            return false;
        }
        ::AssignProcessToJobObject(out->job, pi.hProcess);
        ::ResumeThread(pi.hThread);
        out->procs.push_back(pi);
        // Its first line is its window. Polled, so a helper that never
        // writes costs 10 s, not the run.
        std::string line;
        const ULONGLONG deadline = ::GetTickCount64() + 10000;
        while (line.find('\n') == std::string::npos && ::GetTickCount64() < deadline) {
            DWORD avail = 0;
            if (!::PeekNamedPipe(readEnd, nullptr, 0, nullptr, &avail, nullptr)) break;
            if (!avail) {
                ::Sleep(5);
                continue;
            }
            char buf[64];
            DWORD got = 0;
            if (!::ReadFile(readEnd, buf, std::min<DWORD>(avail, sizeof(buf)), &got, nullptr) || !got) break;
            line.append(buf, got);
        }
        ::CloseHandle(readEnd);
        const HWND w = reinterpret_cast<HWND>(static_cast<uintptr_t>(std::strtoull(line.c_str(), nullptr, 10)));
        if (!w || !::IsWindow(w)) {
            fprintf(stderr, "[test-window] a sibling window did not start (read \"%s\")\n", line.c_str());
            return false;
        }
        out->windows.push_back(w);
    }
    return true;
}
}  // namespace

int RunSiblingTestWindow(HINSTANCE hInstance) {
    WNDCLASSEXW wc = { sizeof(wc) };
    wc.lpfnWndProc = ::DefWindowProcW;
    wc.hInstance = hInstance;
    wc.lpszClassName = L"MagerieSiblingTestWindow";
    ::RegisterClassExW(&wc);
    // A test window's shape: top-level, captioned, a real size, cloaked
    // before it is shown so nothing reaches the screen, and never activated.
    const HWND w = ::CreateWindowExW(0, wc.lpszClassName, L"Magerie sibling test window", WS_OVERLAPPEDWINDOW,
                                     0, 0, 640, 400, nullptr, nullptr, hInstance, nullptr);
    if (!w) return 1;
    const BOOL cloak = TRUE;
    ::DwmSetWindowAttribute(w, DWMWA_CLOAK, &cloak, sizeof(cloak));
    ::ShowWindow(w, SW_SHOWNOACTIVATE);
    char line[32];
    const int n = std::snprintf(line, sizeof(line), "%llu\n", static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(w)));
    DWORD wrote = 0;
    ::WriteFile(::GetStdHandle(STD_OUTPUT_HANDLE), line, static_cast<DWORD>(n), &wrote, nullptr);
    // Pumped, so Windows never takes it for hung; ended by the job, or here.
    ::SetTimer(nullptr, 0, 60000, nullptr);
    MSG msg;
    while (::GetMessageW(&msg, nullptr, 0, 0) > 0) {
        if (msg.message == WM_TIMER && !msg.hwnd) break;
        ::DispatchMessageW(&msg);
    }
    return 0;
}

bool ForegroundHandBackRequest(const char* track, ForegroundHandBack* out) {
    if (!g_testConfig.testMode || !out) return false;
    const HWND kept = g_lastForeignForeground;
    const std::string how = track ? track : "";
    if (how == "siblings" || how == "sibling-tracked") {
        SiblingWindows siblings;
        const bool started = StartSiblingWindows(2, &siblings);
        out->siblingsCloaked = started;
        for (size_t i = 0; i < siblings.procs.size(); i++) out->siblings.push_back(static_cast<int>(siblings.procs[i].dwProcessId));
        for (HWND w : siblings.windows) {
            DWORD cloaked = 0;
            const bool isCloaked = SUCCEEDED(::DwmGetWindowAttribute(w, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked;
            if (!::IsWindowVisible(w) || !isCloaked || !ForeignPid(w)) out->siblingsCloaked = false;
        }
        if (!started) return true;
        if (how == "siblings") {
            // The person's window in front, then each sibling's hidden one
            // comes to the foreground in turn, as the shards' did (#1137).
            g_lastForeignForeground = ::GetShellWindow();
            for (HWND w : siblings.windows) OnForegroundChanged(nullptr, EVENT_SYSTEM_FOREGROUND, w, OBJID_WINDOW, CHILDID_SELF, 0, 0);
        } else {
            // One was tracked outright: in front when this run started, or
            // before it was cloaked.
            g_lastForeignForeground = siblings.windows.front();
        }
        const HandBackTarget t = ChooseHandBackTarget();
        g_lastForeignForeground = kept;
        out->source = t.source;
        out->pid = static_cast<int>(t.pid);
        return true;
    }
    if (how == "gone") {
        // A real window, tracked, then closed: what a foreign window that
        // closes mid-run leaves behind (m131, 4 Nov: Docker Desktop starting
        // WSLg). Never shown; message-only windows are not top-level, so a
        // hidden popup.
        const HWND w = ::CreateWindowExW(WS_EX_TOOLWINDOW, L"STATIC", L"", WS_POPUP, 0, 0, 1, 1,
                                         nullptr, nullptr, ::GetModuleHandleW(nullptr), nullptr);
        g_lastForeignForeground = w;
        if (w) ::DestroyWindow(w);
    } else if (how == "shell") {
        g_lastForeignForeground = ::GetShellWindow();
    }
    const HandBackTarget t = ChooseHandBackTarget();
    g_lastForeignForeground = kept;
    out->source = t.source;
    out->pid = static_cast<int>(t.pid);
    return true;
}

void NoteTestWindowActivated(HWND hwnd, WPARAM wParam, LPARAM) {
    if (!PlacesWindow() || LOWORD(wParam) == WA_INACTIVE) return;
    g_testWindow.activations++;
    if (::GetForegroundWindow() != hwnd) return;
    g_testWindow.foregroundTakes++;
    g_testWindow.takenAt = NowMs();
    constexpr UINT_PTR kHandBackTimer = 0x7E57;
    if (g_testWindow.hidden) ::SetTimer(hwnd, kHandBackTimer, USER_TIMER_MINIMUM, HandBackForeground);
    else fprintf(stderr, "[test-window] took the foreground while shown: kept\n");
}

void PrintTestWindowStats() {
    if (!g_testWindow.placed) return;
    const double ms = g_testWindow.shownMs + (g_testWindow.shownAt ? NowMs() - g_testWindow.shownAt : 0.0);
    fprintf(stderr, "[test-window] shown %d time(s), %.0f ms in all; activated %d time(s), the foreground %d of them; %d dialog(s) hidden\n",
            g_testWindow.shows, ms, g_testWindow.activations, g_testWindow.foregroundTakes, g_dialogsHidden.load());
    PrintTimerFooting();
}

// Whether a person can see the window (#1305). A test window shown under a
// maximized browser composes and presents, but DWM puts none of its frames
// on the screen, so a "visible" timing run measured a covered window
// (set D, 22 Nov 2026: 22 of 25 launches fully covered). So a placed run
// says, at its first present, what part of the window is on a monitor with
// no visible window above it, and at its 120th whether DXGI's frame
// statistics are live. Those are context only: they stopped for a covered
// window, but also for a fully uncovered one on a second display (set E,
// 22 Nov 2026). Read only: nothing is moved.
namespace {
bool IsCloaked(HWND hwnd) {
    DWORD c = 0;
    return SUCCEEDED(::DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &c, sizeof(c))) && c;
}

// The part of a window DWM draws: its window rect without the invisible
// resize border (a maximized browser's rect reaches 13 px onto the next
// monitor, set F, 22 Nov 2026). The window rect if DWM does not say.
RECT VisibleBounds(HWND w) {
    RECT r{};
    if (FAILED(::DwmGetWindowAttribute(w, DWMWA_EXTENDED_FRAME_BOUNDS, &r, sizeof(r))) || r.right <= r.left)
        ::GetWindowRect(w, &r);
    return r;
}

LONG64 RegionArea(HRGN rgn) {
    const DWORD bytes = ::GetRegionData(rgn, 0, nullptr);
    if (!bytes) return 0;
    std::vector<char> buf(bytes);
    auto* data = reinterpret_cast<RGNDATA*>(buf.data());
    if (!::GetRegionData(rgn, bytes, data)) return 0;
    const RECT* r = reinterpret_cast<const RECT*>(data->Buffer);
    LONG64 area = 0;
    for (DWORD i = 0; i < data->rdh.nCount; ++i) area += LONG64(r[i].right - r[i].left) * (r[i].bottom - r[i].top);
    return area;
}

BOOL CALLBACK AddMonitor(HMONITOR, HDC, LPRECT rc, LPARAM rgn) {
    const HRGN m = ::CreateRectRgnIndirect(rc);
    ::CombineRgn(reinterpret_cast<HRGN>(rgn), reinterpret_cast<HRGN>(rgn), m, RGN_OR);
    ::DeleteObject(m);
    return TRUE;
}

// The class and exe of a window above ours, for the line.
std::string Describe(HWND w) {
    wchar_t cls[64] = {};
    ::GetClassNameW(w, cls, 64);
    std::string out = os::WideToUtf8(cls);
    DWORD pid = 0;
    ::GetWindowThreadProcessId(w, &pid);
    if (const HANDLE p = ::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)) {
        wchar_t path[MAX_PATH] = {};
        DWORD n = MAX_PATH;
        if (::QueryFullProcessImageNameW(p, 0, path, &n)) {
            const wchar_t* base = wcsrchr(path, L'\\');
            out += " (" + os::WideToUtf8(base ? base + 1 : path) + ")";
        }
        ::CloseHandle(p);
    }
    return out;
}

void PrintShownAtFirstPresent(HWND hwnd) {
    const char* mode = IsCloaked(hwnd) ? "cloaked" : ::IsIconic(hwnd) ? "minimized" : g_testWindow.hidden ? "offscreen" : "shown";
    const RECT me = VisibleBounds(hwnd);
    const LONG64 whole = LONG64(me.right - me.left) * (me.bottom - me.top);
    const HRGN seen = ::CreateRectRgn(0, 0, 0, 0);
    ::EnumDisplayMonitors(nullptr, nullptr, AddMonitor, reinterpret_cast<LPARAM>(seen));
    const HRGN mine = ::CreateRectRgnIndirect(&me);
    ::CombineRgn(seen, seen, mine, RGN_AND);
    ::DeleteObject(mine);
    std::string above;
    int covering = 0;
    for (HWND w = ::GetWindow(hwnd, GW_HWNDPREV); w; w = ::GetWindow(w, GW_HWNDPREV)) {
        if (!::IsWindowVisible(w) || ::IsIconic(w) || IsCloaked(w)) continue;
        const RECT o = VisibleBounds(w);
        RECT x{};
        if (!::IntersectRect(&x, &o, &me)) continue;
        const HRGN r = ::CreateRectRgnIndirect(&o);
        ::CombineRgn(seen, seen, r, RGN_DIFF);
        ::DeleteObject(r);
        if (++covering <= 4) above += (covering > 1 ? ", " : "") + Describe(w);
    }
    const LONG64 shown = whole > 0 ? RegionArea(seen) : 0;
    ::DeleteObject(seen);
    // Floored: 99.9% is not all of it.
    const int pct = whole > 0 ? int(shown * 100 / whole) : 0;
    if (covering > 4) above += ", +" + std::to_string(covering - 4);
    fprintf(stderr, "[test-window] at the first present: %s, %d%% of it on a screen with nothing above it (#1305); above it: %s\n",
            mode, pct, covering ? above.c_str() : "nothing");
}
}  // namespace

static bool g_shownSaid = false, g_framesSaid = false;

bool TestWindowShownCheckDue(uint64_t presents) {
    return g_testWindow.placed && (!g_shownSaid || (!g_framesSaid && presents >= 120));
}

void NoteTestWindowShown(HWND hwnd, uint64_t, bool statsLive, int lag) {
    if (!g_shownSaid) {
        g_shownSaid = true;
        PrintShownAtFirstPresent(hwnd);
        return;
    }
    g_framesSaid = true;
    if (statsLive) fprintf(stderr, "[test-window] after 120 presents: frame statistics live (#1305)\n");
    else if (lag < 0) fprintf(stderr, "[test-window] after 120 presents: frame statistics unread (#1305)\n");
    else fprintf(stderr, "[test-window] after 120 presents: frame statistics stopped, %d behind (#1305)\n", lag);
}

void FitMainWindow(HWND hwnd) {
    RECT cr, wr;
    ::GetClientRect(hwnd, &cr);
    ::GetWindowRect(hwnd, &wr);
    const UINT wdpi  = ::GetDpiForWindow(hwnd);
    const float scale = wdpi > 0 ? wdpi / 96.0f : 1.0f;
    const int ncW = (wr.right - wr.left) - cr.right;   // physical, 0 under custom chrome
    const int ncH = (wr.bottom - wr.top) - cr.bottom;
    if (g_testConfig.testMode) {
        SizeMainWindowClient(hwnd, kTestClientWidth, kTestClientHeight);
        PlaceTestWindow(hwnd);
    } else {
        int w = static_cast<int>(kDefaultClientWidth  * scale) + ncW;
        int h = static_cast<int>(kDefaultClientHeight * scale) + ncH;
        MONITORINFO mi = { sizeof(MONITORINFO) };
        if (::GetMonitorInfoW(::MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY), &mi)) {
            const RECT& wk = mi.rcWork;
            const int workW = wk.right - wk.left;
            const int workH = wk.bottom - wk.top;
            if (w > workW) w = workW;
            if (h > workH) h = workH;
            ::SetWindowPos(hwnd, nullptr, wk.left + (workW - w) / 2, wk.top + (workH - h) / 2,
                           w, h, SWP_NOZORDER | SWP_NOACTIVATE);
        } else {
            ::SetWindowPos(hwnd, nullptr, 0, 0, w, h, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
        }
        if (PlacesWindow()) PlaceTestWindow(hwnd);
    }
}

bool HandleWindowMessage(HWND hwnd, App* app, UINT uMsg, WPARAM wParam, LPARAM lParam, LRESULT* out) {
    switch (uMsg) {
        // Captionless-window pattern: returning 0 from WM_NCCALCSIZE with
        // wParam=TRUE tells Windows the client area covers the whole window
        // — same effect as macOS's NSWindowStyleMaskFullSizeContentView.
        // The OS caption + min/max/close buttons disappear; JS draws them.
        // Resize edges live in the client area now too, so WM_NCHITTEST
        // (below) has to classify them by hand.
        //
        // Maximize gotcha: a maximized captionless window has its frame
        // (SM_CXSIZEFRAME + SM_CXPADDEDBORDER per edge ≈ 8px) extending
        // PAST the work-area edges by design. Without an inset our client
        // content at left:0 / top:0 lands off-screen on every side and the
        // visible padding shrinks. Inset rgrc[0] by the frame metrics when
        // maximized so the JS layout sees the visible portion of the screen.
        case WM_NCCALCSIZE: {
            if (g_useCustomChrome) {
                // Return 0 for BOTH wParam forms so the client area covers the
                // whole window and the OS caption stays suppressed. wParam ==
                // TRUE carries NCCALCSIZE_PARAMS (rgrc[0] = proposed client
                // rect); wParam == FALSE carries a bare RECT and is a simpler
                // query. Delegating the wParam == FALSE form to DefWindowProc
                // re-reserves the caption (the window still has WS_CAPTION from
                // WS_OVERLAPPEDWINDOW), stacking the OS titlebar on top of the
                // JS-drawn one. The maximize inset only applies to the wParam
                // == TRUE form (the FALSE form has no rgrc array to inset).
                if (wParam == TRUE) {
                    WINDOWPLACEMENT wp = { sizeof(WINDOWPLACEMENT) };
                    ::GetWindowPlacement(hwnd, &wp);
                    if (wp.showCmd == SW_SHOWMAXIMIZED) {
                        auto* params = reinterpret_cast<NCCALCSIZE_PARAMS*>(lParam);
                        UINT dpi = ::GetDpiForWindow(hwnd);
                        int frameX  = ::GetSystemMetricsForDpi(SM_CXSIZEFRAME, dpi);
                        int frameY  = ::GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi);
                        int padding = ::GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
                        int insetX = frameX + padding;
                        int insetY = frameY + padding;
                        params->rgrc[0].left   += insetX;
                        params->rgrc[0].top    += insetY;
                        params->rgrc[0].right  -= insetX;
                        params->rgrc[0].bottom -= insetY;
                    }
                }
                return Handled(out, 0);
            }
            return false;  // Native chrome → DefWindowProc draws the OS caption.
        }

        // Hit-test classification for the captionless window. Mirrors the
        // Mac side: `mouseDownCanMoveWindow=NO` on MetalView + a JS-side
        // hit-test via `App::IsPointInWindowDraggableRegion`. Order matters
        // — resize handles first (they sit on top of any draggable region),
        // then JS-declared drag regions, then HTCLIENT for everything else.
        case WM_NCHITTEST: {
            if (!g_useCustomChrome) return false;  // Native chrome → DefWindowProc.

            POINT screenPt = { GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
            RECT rcWindow;
            ::GetWindowRect(hwnd, &rcWindow);

            // Resize border check (only when not maximized — a maximized
            // window snaps to the work-area rect; resize handles outside
            // that rect would extend past the screen edge).
            WINDOWPLACEMENT wp = { sizeof(WINDOWPLACEMENT) };
            ::GetWindowPlacement(hwnd, &wp);
            const bool isMaximized = wp.showCmd == SW_SHOWMAXIMIZED;
            if (!isMaximized) {
                const bool top    = screenPt.y < rcWindow.top    + kResizeBorderPx;
                const bool bottom = screenPt.y >= rcWindow.bottom - kResizeBorderPx;
                const bool left   = screenPt.x < rcWindow.left   + kResizeBorderPx;
                const bool right  = screenPt.x >= rcWindow.right  - kResizeBorderPx;
                if (top    && left)  return Handled(out, HTTOPLEFT);
                if (top    && right) return Handled(out, HTTOPRIGHT);
                if (bottom && left)  return Handled(out, HTBOTTOMLEFT);
                if (bottom && right) return Handled(out, HTBOTTOMRIGHT);
                if (top)    return Handled(out, HTTOP);
                if (bottom) return Handled(out, HTBOTTOM);
                if (left)   return Handled(out, HTLEFT);
                if (right)  return Handled(out, HTRIGHT);
            }

            // Convert to client coords for the JS hit-test (logical pixels
            // — same coord space JS lays out in).
            POINT clientPt = screenPt;
            ::ScreenToClient(hwnd, &clientPt);
            UINT dpi = ::GetDpiForWindow(hwnd);
            float dpiScale = static_cast<float>(dpi) / 96.0f;
            if (dpiScale <= 0.0f) dpiScale = 1.0f;
            const float logicalX = static_cast<float>(clientPt.x) / dpiScale;
            const float logicalY = static_cast<float>(clientPt.y) / dpiScale;

            if (app && app->IsPointInWindowDraggableRegion(logicalX, logicalY)) {
                return Handled(out, HTCAPTION);
            }

            return Handled(out, HTCLIENT);
        }

        // Tests: setWindowSize may outgrow the screen (default max track size).
        case WM_GETMINMAXINFO: {
            if (!g_testConfig.testMode) return false;
            auto* mmi = reinterpret_cast<MINMAXINFO*>(lParam);
            mmi->ptMaxTrackSize = { 16384, 16384 };
            return Handled(out, 0);
        }

        case WM_DPICHANGED: {
            RECT* suggested = reinterpret_cast<RECT*>(lParam);
            SetWindowPos(hwnd, nullptr,
                suggested->left, suggested->top,
                suggested->right - suggested->left,
                suggested->bottom - suggested->top,
                SWP_NOZORDER | SWP_NOACTIVATE);
            UpdateWindowIcons(hwnd);  // re-scale the window icons for the new DPI
            magerie::MarkFrameDirty();
            return Handled(out, 0);
        }

        // File drop from Explorer (or any source that posts WM_DROPFILES).
        // Mirrors the Mac performDragOperation: path in MetalView.mm:842-871
        // — extract UTF-16 paths, convert to UTF-8, route through
        // App::OnFileDrop(paths, x, y) where x/y are window-client coords.
        case WM_DROPFILES: {
            if (!app) {
                ::DragFinish(reinterpret_cast<HDROP>(wParam));
                return Handled(out, 0);
            }
            HDROP hDrop = reinterpret_cast<HDROP>(wParam);

            // Drop point — client coordinates per Win32 docs, but in PHYSICAL
            // pixels. JS lays out in LOGICAL pixels, so scale by DPI exactly
            // like the pointer path (WM_MOUSEMOVE / WM_NCHITTEST above). Without
            // this, a drop on a >100% display lands dpiScale-times too far
            // south-east (#418).
            POINT pt = {0, 0};
            ::DragQueryPoint(hDrop, &pt);
            UINT dropDpi = ::GetDpiForWindow(hwnd);
            float dropDpiScale = static_cast<float>(dropDpi) / 96.0f;
            if (dropDpiScale <= 0.0f) dropDpiScale = 1.0f;

            // First call with index 0xFFFFFFFF returns the file count.
            UINT count = ::DragQueryFileW(hDrop, 0xFFFFFFFF, nullptr, 0);
            std::vector<std::string> filePaths;
            filePaths.reserve(count);

            for (UINT i = 0; i < count; ++i) {
                UINT len = ::DragQueryFileW(hDrop, i, nullptr, 0);
                if (len == 0) continue;
                std::wstring wide(len + 1, L'\0');
                UINT written = ::DragQueryFileW(hDrop, i, wide.data(), len + 1);
                if (written == 0) continue;
                wide.resize(written);

                std::string utf8 = os::WideToUtf8(wide);
                if (utf8.empty()) continue;
                filePaths.push_back(std::move(utf8));
            }
            ::DragFinish(hDrop);

            app->OnFileDrop(filePaths,
                            static_cast<float>(pt.x) / dropDpiScale,
                            static_cast<float>(pt.y) / dropDpiScale);
            return Handled(out, 0);
        }

        case WM_SETCURSOR: {
            if (LOWORD(lParam) == HTCLIENT && app) {
                SetCursor(ResolveCursorForCurrentState());
                return Handled(out, TRUE);
            }
            return false;
        }

        default:
            return false;
    }
}

void ConnectWindowToApp(HWND hwnd, App* app) {
    g_hwnd = hwnd;
    g_app = app;
    // The export's drawn cursor (record/ExportCursor.h, #1135): the window's
    // own cursors as images, from the style map WM_SETCURSOR uses.
    g_app->SetCursorImages(SystemCursorImage);
    // Record Mode's export: this window's own video (WindowsWindowVideo.h).
    // Before Initialize, which makes the export over it.
    g_app->SetWindowVideoCapture(MakeWindowsWindowVideo(hwnd));
    // TEST ONLY (#911): the cursor WM_SETCURSOR would set now, read without
    // the real pointer (a test cannot park it over the window), plus the
    // process's GDI / USER object counts for the handle-leak pin.
    g_app->SetCursorStateProbeForTests([] {
        magerie::CursorStateForTests s;
        const HCURSOR h = ResolveCursorForCurrentState();
        s.cursor = CursorNameForTests(h);
        if (h && h == g_customCursor) {
            ICONINFO ii = {};
            if (GetIconInfo(h, &ii)) {
                BITMAP bm = {};
                if (ii.hbmColor && GetObject(ii.hbmColor, sizeof(bm), &bm)) {
                    s.width = bm.bmWidth;
                    s.height = bm.bmHeight;
                }
                if (ii.hbmColor) DeleteObject(ii.hbmColor);
                if (ii.hbmMask) DeleteObject(ii.hbmMask);
            }
        }
        s.gdiObjects = static_cast<int>(GetGuiResources(GetCurrentProcess(), GR_GDIOBJECTS));
        s.userObjects = static_cast<int>(GetGuiResources(GetCurrentProcess(), GR_USEROBJECTS));
        s.current = CursorNameForTests(GetCursor());
        s.hasAt = CursorClientPos(g_hwnd, &s.atX, &s.atY);
        return s;
    });

    // Wire the JS-side `magerie.setNativeTitlebar(useNative)` to actually
    // flip chrome modes on the HWND. Mac does the equivalent through
    // `setNativeTitlebarMode:` on the MagerieWindow (Window.mm:517). We
    // toggle the `g_useCustomChrome` flag the NC handlers branch on and
    // force a frame recalc so Windows picks it up; `SWP_FRAMECHANGED` is
    // what tells DWM "re-run WM_NCCALCSIZE for this window."
    g_app->SetTitlebarModeCallback([](bool useNative) {
        g_useCustomChrome = !useNative;
        if (g_hwnd) {
            ::SetWindowPos(g_hwnd, nullptr, 0, 0, 0, 0,
                           SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE |
                           SWP_NOZORDER | SWP_NOACTIVATE);
        }
    });

    // Window controls — wire `magerie.window.{minimize,maximize,close}` to
    // SC_MINIMIZE / SC_MAXIMIZE|SC_RESTORE / SC_CLOSE. The maximize toggle
    // checks current window state so a second click restores instead of
    // re-maximizing (matches what the OS-drawn maximize button does).
    g_app->SetWindowMinimizeCallback([]() {
        if (g_hwnd) ::PostMessage(g_hwnd, WM_SYSCOMMAND, SC_MINIMIZE, 0);
    });
    g_app->SetWindowMaximizeToggleCallback([]() {
        if (!g_hwnd) return;
        WINDOWPLACEMENT wp = { sizeof(WINDOWPLACEMENT) };
        ::GetWindowPlacement(g_hwnd, &wp);
        const WPARAM cmd = wp.showCmd == SW_SHOWMAXIMIZED ? SC_RESTORE : SC_MAXIMIZE;
        ::PostMessage(g_hwnd, WM_SYSCOMMAND, cmd, 0);
    });
    g_app->SetWindowCloseCallback([]() {
        if (g_hwnd) ::PostMessage(g_hwnd, WM_SYSCOMMAND, SC_CLOSE, 0);
    });

    // Hardware brush ring — JS calls `magerie.setCustomCursor(rgba, w, h, hx, hy)`
    // for small brushes (≤128 px screen) and `clearCustomCursor` to drop back to
    // the OS cursor. Convert the RGBA pixels to an HCURSOR, cache it, then
    // re-resolve through the shared helper so any active cursor style override
    // still wins (e.g. "crosshair" during a stroke). Mirrors the Mac path at
    // Window.mm:199-238.
    g_app->SetCustomCursorCallback([](const uint8_t* rgba, int width, int height,
                                       int hotspotX, int hotspotY) {
        // CreateIconIndirect returns a fresh handle each call, and leaking 60 of
        // those a second while a slider drags would gnaw GDI handles in a hurry,
        // so the previous one is released. AFTER its replacement is applied:
        // destroying the cursor that is on screen first left a dead handle
        // current until the next WM_SETCURSOR whenever the pointer was not over
        // the window (#911). A clear (rgba null) drops it the same way.
        const HCURSOR previous = g_customCursor;
        g_customCursor = (rgba && width > 0 && height > 0)
            ? CreateCursorFromRGBA(rgba, width, height, hotspotX, hotspotY)
            : nullptr;
        ApplyCursorIfOverWindow();
        if (previous) {
            if (GetCursor() == previous) SetCursor(ResolveCursorForCurrentState());
            DestroyCursor(previous);
        }
    });

    // Cursor style changes (`magerie.setCursorOverride(...)` from JS) only
    // visibly take effect on the next mouse move otherwise — `WM_SETCURSOR`
    // doesn't fire spontaneously. Re-apply immediately if the mouse is in
    // our window so style transitions (e.g. brush ring → crosshair when
    // the stroke begins, or hover overrides while the mouse is held still)
    // don't lag. Mirrors Mac's `SetCursorChangeCallback` shape.
    g_app->SetCursorChangeCallback([](const std::string& /*cursorStyle*/) {
        ApplyCursorIfOverWindow();
    });
}

void DisconnectWindowFromApp() {
    // Clear the cursor callbacks before destroying the App — they capture
    // `g_app` by name and dereference it; a stray JS-driven cursor change
    // landing between Shutdown and reset would otherwise null-deref.
    g_app->SetCustomCursorCallback(nullptr);
    g_app->SetCursorChangeCallback(nullptr);
    if (g_customCursor) {
        DestroyCursor(g_customCursor);
        g_customCursor = nullptr;
    }
    g_app = nullptr;
}

} // namespace magerie
