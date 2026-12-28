// Windows screen colour sampler (WindowsEyedropper.h).
//
// Two layered, top-most tool windows while it is up:
//   - the catcher covers the whole virtual desktop at alpha 1 (alpha 0 would
//     let the click through to what is under it): it takes the click, the
//     keys and the mouse capture, and shows a cross cursor;
//   - the loupe follows the cursor: click-through (WS_EX_TRANSPARENT), never
//     activated, drawn with UpdateLayeredWindow.
// Pixels come from BitBlt off the screen DC WITHOUT CAPTUREBLT, which leaves
// layered windows (both of ours) out, so the sampler never samples itself.
// Every coordinate is in physical pixels: the process is per-monitor DPI
// aware (WinMain), and BitBlt, GetCursorPos and window positions agree.
//
// It picks on the button's release, not its press, so the release never
// lands on whatever is under the cursor once the catcher has gone, and only
// a release whose press the catcher saw: the click that started the sampler
// (a toolbar button) may still be down when the catcher takes the capture.
// The overlay opens on the next main-loop turn, outside the JS call that
// asked for it, as NSColorSampler does on macOS.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "platform/windows/WindowsEyedropper.h"
#include "async/MainThreadQueue.h"

#include <windows.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cwctype>
#include <memory>
#include <string>
#include <vector>

namespace magerie {

namespace {

constexpr int kCells = 11;             // the loupe shows kCells x kCells pixels
constexpr int kCellPx = 10;            // each one this big (at 96 dpi)
constexpr int kLabelPx = 24;           // the strip under the grid with the hex (at 96 dpi)
constexpr int kOffsetPx = 24;          // the loupe's distance from the cursor (at 96 dpi)
constexpr UINT_PTR kRefreshTimer = 1;  // the loupe follows the screen too, not only the mouse
constexpr UINT kRefreshMs = 33;
constexpr COLORREF kTestScreen = RGB(255, 0, 0);  // what an armed probe's sampler reads
const wchar_t* const kCatcherClass = L"MagerieEyedropperCatcher";
const wchar_t* const kLoupeClass = L"MagerieEyedropperLoupe";

class Sampler;
std::shared_ptr<Sampler> g_active;  // the one sampler up, if any

struct Probe {
    bool armed = false;
    int presented = 0;
    std::weak_ptr<Sampler> last;
};
Probe& TheProbe() {
    static Probe probe;
    return probe;
}

std::string Hex(COLORREF c) {
    char buf[8];
    snprintf(buf, sizeof(buf), "#%02x%02x%02x", GetRValue(c), GetGValue(c), GetBValue(c));
    return buf;
}

uint32_t Argb(COLORREF c) {
    return 0xFF000000u | (static_cast<uint32_t>(GetRValue(c)) << 16) |
           (static_cast<uint32_t>(GetGValue(c)) << 8) | GetBValue(c);
}

COLORREF FromBgra(uint32_t v) {
    return RGB((v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF);
}

// A top-down 32-bit DIB selected into a memory DC; released when it goes.
struct Dib {
    HDC dc = nullptr;
    HBITMAP bitmap = nullptr;
    HGDIOBJ old = nullptr;
    uint32_t* px = nullptr;
    int w = 0, h = 0;
    Dib(HDC like, int width, int height) : w(width), h(height) {
        BITMAPINFO bi{};
        bi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        bi.bmiHeader.biWidth = width;
        bi.bmiHeader.biHeight = -height;
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = BI_RGB;
        void* bits = nullptr;
        dc = ::CreateCompatibleDC(like);
        bitmap = ::CreateDIBSection(like, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);
        if (dc && bitmap) {
            old = ::SelectObject(dc, bitmap);
            px = static_cast<uint32_t*>(bits);
            std::memset(px, 0, static_cast<size_t>(width) * height * 4);
        }
    }
    ~Dib() {
        if (dc && old) ::SelectObject(dc, old);
        if (bitmap) ::DeleteObject(bitmap);
        if (dc) ::DeleteDC(dc);
    }
    bool Ok() const { return px != nullptr; }
    void Fill(int x0, int y0, int x1, int y1, uint32_t argb) {
        x0 = std::max(x0, 0); y0 = std::max(y0, 0); x1 = std::min(x1, w); y1 = std::min(y1, h);
        for (int y = y0; y < y1; y++)
            for (int x = x0; x < x1; x++) px[y * w + x] = argb;
    }
    void Outline(int x0, int y0, int x1, int y1, int t, uint32_t argb) {
        Fill(x0, y0, x1, y0 + t, argb);
        Fill(x0, y1 - t, x1, y1, argb);
        Fill(x0, y0, x0 + t, y1, argb);
        Fill(x1 - t, y0, x1, y1, argb);
    }
};

class Sampler : public std::enable_shared_from_this<Sampler> {
public:
    Sampler(EyedropperAnswer answer, bool testScreen)
        : _answer(std::move(answer)), _testScreen(testScreen) {}
    ~Sampler() { DestroyWindows(); }

    // The real sampler's windows; false when they could not be made.
    bool Open();
    // The click: answers the pixel under the cursor. `now` answers inside
    // this call (the probe); otherwise on the next main-loop turn.
    void Pick(bool now) {
        POINT at{};
        ::GetCursorPos(&at);
        Finish(Hex(Read(at, nullptr)), now);
    }
    // Esc, a right-click, losing the screen: answers "".
    void Cancel(bool now) { Finish("", now); }
    // Gone without an answer (the probe's disarm).
    void Drop() {
        _answer = nullptr;
        Finish("", true);
    }

    static LRESULT CALLBACK CatcherProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam);

private:
    COLORREF Read(POINT at, std::vector<COLORREF>* grid);
    void UpdateLoupe();
    void Finish(const std::string& hex, bool now);
    void DestroyWindows();

    EyedropperAnswer _answer;
    bool _testScreen;
    bool _finished = false;
    bool _pressed = false;  // the catcher saw the left button go down
    HWND _catcher = nullptr;
    HWND _loupe = nullptr;
};

// The pixel at `at`, and with `grid` the kCells x kCells around it (row by
// row; off-screen ones read black).
COLORREF Sampler::Read(POINT at, std::vector<COLORREF>* grid) {
    if (_testScreen) {
        if (grid) grid->assign(kCells * kCells, kTestScreen);
        return kTestScreen;
    }
    const int half = kCells / 2;
    COLORREF centre = RGB(0, 0, 0);
    HDC screen = ::GetDC(nullptr);
    {
        Dib dib(screen, kCells, kCells);
        if (dib.Ok()) {
            ::BitBlt(dib.dc, 0, 0, kCells, kCells, screen, at.x - half, at.y - half, SRCCOPY);
            ::GdiFlush();
            if (grid) {
                grid->resize(kCells * kCells);
                for (int i = 0; i < kCells * kCells; i++) (*grid)[i] = FromBgra(dib.px[i]);
            }
            centre = FromBgra(dib.px[half * kCells + half]);
        }
    }
    ::ReleaseDC(nullptr, screen);
    return centre;
}

bool Sampler::Open() {
    HINSTANCE instance = ::GetModuleHandleW(nullptr);
    static bool registered = false;
    if (!registered) {
        auto add = [](const WNDCLASSEXW& wc) {
            return ::RegisterClassExW(&wc) != 0 || ::GetLastError() == ERROR_CLASS_ALREADY_EXISTS;
        };
        WNDCLASSEXW catcher{};
        catcher.cbSize = sizeof(catcher);
        catcher.lpfnWndProc = CatcherProc;
        catcher.hInstance = instance;
        catcher.hCursor = ::LoadCursorW(nullptr, IDC_CROSS);
        catcher.hbrBackground = static_cast<HBRUSH>(::GetStockObject(BLACK_BRUSH));
        catcher.lpszClassName = kCatcherClass;
        WNDCLASSEXW loupe{};
        loupe.cbSize = sizeof(loupe);
        loupe.lpfnWndProc = ::DefWindowProcW;
        loupe.hInstance = instance;
        loupe.lpszClassName = kLoupeClass;
        registered = add(catcher) && add(loupe);
        if (!registered) return false;
    }
    const int x = ::GetSystemMetrics(SM_XVIRTUALSCREEN);
    const int y = ::GetSystemMetrics(SM_YVIRTUALSCREEN);
    const int w = ::GetSystemMetrics(SM_CXVIRTUALSCREEN);
    const int h = ::GetSystemMetrics(SM_CYVIRTUALSCREEN);
    _catcher = ::CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW, kCatcherClass,
                                 L"Magerie Eyedropper", WS_POPUP, x, y, w, h,
                                 nullptr, nullptr, instance, nullptr);
    if (!_catcher) return false;
    ::SetWindowLongPtrW(_catcher, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
    ::SetLayeredWindowAttributes(_catcher, 0, 1, LWA_ALPHA);
    _loupe = ::CreateWindowExW(WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT |
                               WS_EX_NOACTIVATE, kLoupeClass, L"", WS_POPUP, 0, 0, 1, 1,
                               nullptr, nullptr, instance, nullptr);
    ::ShowWindow(_catcher, SW_SHOW);
    ::SetForegroundWindow(_catcher);
    ::SetFocus(_catcher);
    ::SetCapture(_catcher);
    ::SetCursor(::LoadCursorW(nullptr, IDC_CROSS));
    UpdateLoupe();
    if (_loupe) ::ShowWindow(_loupe, SW_SHOWNOACTIVATE);
    ::SetTimer(_catcher, kRefreshTimer, kRefreshMs, nullptr);
    return true;
}

void Sampler::UpdateLoupe() {
    if (!_loupe) return;
    POINT at{};
    ::GetCursorPos(&at);
    std::vector<COLORREF> grid;
    const COLORREF centre = Read(at, &grid);
    if (grid.size() != static_cast<size_t>(kCells * kCells)) grid.assign(kCells * kCells, centre);

    UINT dpi = ::GetDpiForWindow(_loupe);
    if (!dpi) dpi = 96;
    auto scaled = [dpi](int v) { return ::MulDiv(v, static_cast<int>(dpi), 96); };
    const int cell = scaled(kCellPx);
    const int line = std::max(1, scaled(1));
    const int gridPx = kCells * cell;
    const int w = gridPx + 2 * line;
    const int h = gridPx + scaled(kLabelPx) + 2 * line;

    // Down-right of the cursor, flipped to stay on the cursor's monitor.
    MONITORINFO mi{};
    mi.cbSize = sizeof(mi);
    ::GetMonitorInfoW(::MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST), &mi);
    const int offset = scaled(kOffsetPx);
    POINT pos{at.x + offset, at.y + offset};
    if (pos.x + w > mi.rcMonitor.right) pos.x = at.x - offset - w;
    if (pos.y + h > mi.rcMonitor.bottom) pos.y = at.y - offset - h;

    HDC screen = ::GetDC(nullptr);
    {
        Dib dib(screen, w, h);
        if (dib.Ok()) {
            const uint32_t frame = 0xFF202020u;
            dib.Fill(0, 0, w, h, frame);
            for (int cy = 0; cy < kCells; cy++)
                for (int cx = 0; cx < kCells; cx++)
                    dib.Fill(line + cx * cell, line + cy * cell, line + (cx + 1) * cell,
                             line + (cy + 1) * cell, Argb(grid[cy * kCells + cx]));
            // The centre pixel: white outside, black inside, so it shows on any colour.
            const int c0x = line + (kCells / 2) * cell, c0y = line + (kCells / 2) * cell;
            dib.Outline(c0x - line, c0y - line, c0x + cell + line, c0y + cell + line, line, 0xFFFFFFFFu);
            dib.Outline(c0x, c0y, c0x + cell, c0y + cell, line, 0xFF000000u);

            // The strip: a swatch of the centre colour, then its hex.
            const int top = line + gridPx;
            const int pad = scaled(4);
            const int swatch = h - line - top - 2 * pad;
            dib.Fill(line + pad, top + pad, line + pad + swatch, top + pad + swatch, Argb(centre));
            const std::string hex = Hex(centre);
            std::wstring text(hex.begin(), hex.end());
            for (auto& ch : text) ch = static_cast<wchar_t>(::towupper(ch));
            HFONT font = ::CreateFontW(-scaled(13), 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE,
                                       DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                       CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
            HGDIOBJ oldFont = font ? ::SelectObject(dib.dc, font) : nullptr;
            ::SetBkMode(dib.dc, TRANSPARENT);
            ::SetTextColor(dib.dc, RGB(240, 240, 240));
            RECT textRect{line + 2 * pad + swatch, top, w - line, h - line};
            ::DrawTextW(dib.dc, text.c_str(), -1, &textRect, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
            if (oldFont) ::SelectObject(dib.dc, oldFont);
            if (font) ::DeleteObject(font);
            ::GdiFlush();
            // GDI text leaves alpha at 0; the loupe is opaque throughout.
            for (int i = 0; i < w * h; i++) dib.px[i] |= 0xFF000000u;

            POINT src{0, 0};
            SIZE size{w, h};
            BLENDFUNCTION blend{AC_SRC_OVER, 0, 255, AC_SRC_ALPHA};
            ::UpdateLayeredWindow(_loupe, screen, &pos, &size, dib.dc, &src, 0, &blend, ULW_ALPHA);
        }
    }
    ::ReleaseDC(nullptr, screen);
}

void Sampler::Finish(const std::string& hex, bool now) {
    if (_finished) return;
    _finished = true;
    // g_active may hold the last reference: keep this alive to the end of
    // the call (the caller may be this sampler's own window procedure).
    std::shared_ptr<Sampler> self = shared_from_this();
    EyedropperAnswer answer = std::move(_answer);
    _answer = nullptr;
    DestroyWindows();
    if (g_active.get() == this) g_active.reset();
    if (!answer) return;
    if (now) {
        answer(hex);
    } else {
        MainThreadQueue::Post([answer, hex]() { answer(hex); });
    }
}

void Sampler::DestroyWindows() {
    if (_catcher) {
        // Messages the teardown sends (WM_CAPTURECHANGED, WM_ACTIVATE) find no sampler.
        ::SetWindowLongPtrW(_catcher, GWLP_USERDATA, 0);
        ::KillTimer(_catcher, kRefreshTimer);
        if (::GetCapture() == _catcher) ::ReleaseCapture();
    }
    if (_loupe) ::DestroyWindow(_loupe);
    if (_catcher) ::DestroyWindow(_catcher);
    _loupe = nullptr;
    _catcher = nullptr;
}

LRESULT CALLBACK Sampler::CatcherProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    auto* sampler = reinterpret_cast<Sampler*>(::GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (!sampler || sampler->_finished) return ::DefWindowProcW(hwnd, msg, wParam, lParam);
    switch (msg) {
        case WM_SETCURSOR:
            ::SetCursor(::LoadCursorW(nullptr, IDC_CROSS));
            return TRUE;
        case WM_MOUSEMOVE:
            sampler->UpdateLoupe();
            return 0;
        case WM_TIMER:
            if (wParam == kRefreshTimer) {
                sampler->UpdateLoupe();
                return 0;
            }
            break;
        case WM_LBUTTONDOWN:
            sampler->_pressed = true;
            return 0;
        case WM_RBUTTONDOWN:
        case WM_MBUTTONDOWN:
            return 0;
        case WM_LBUTTONUP:
            if (sampler->_pressed) sampler->Pick(false);
            return 0;
        case WM_RBUTTONUP:
            sampler->Cancel(false);
            return 0;
        case WM_KEYDOWN:
            if (wParam == VK_ESCAPE) {
                sampler->Cancel(false);
                return 0;
            }
            break;
        case WM_CAPTURECHANGED:
            // Another window took the mouse (a system dialog, a drag elsewhere).
            if (reinterpret_cast<HWND>(lParam) != hwnd) sampler->Cancel(false);
            return 0;
        case WM_ACTIVATE:
            // Alt+Tab or a click on the taskbar: the person left the sampler.
            if (LOWORD(wParam) == WA_INACTIVE) sampler->Cancel(false);
            return 0;
        default:
            break;
    }
    return ::DefWindowProcW(hwnd, msg, wParam, lParam);
}

} // namespace

void StartEyedropper(EyedropperAnswer answer) {
    if (std::shared_ptr<Sampler> up = g_active) up->Cancel(false);
    Probe& probe = TheProbe();
    auto sampler = std::make_shared<Sampler>(std::move(answer), probe.armed);
    g_active = sampler;
    if (probe.armed) {
        probe.presented++;
        probe.last = sampler;
        return;
    }
    std::weak_ptr<Sampler> pending = sampler;
    MainThreadQueue::Post([pending]() {
        std::shared_ptr<Sampler> up = pending.lock();
        if (!up || up != g_active) return;  // cancelled before it opened
        if (!up->Open()) {
            fprintf(stderr, "[Dialog] eyedropper: the sampler overlay could not be created (error %lu)\n",
                    ::GetLastError());
            up->Cancel(false);
        }
    });
}

bool EyedropperProbeArmed() {
    return TheProbe().armed;
}

EyedropperProbeState EyedropperProbe(const std::string& op) {
    Probe& probe = TheProbe();
    if (op == "arm") {
        probe = Probe{};
        probe.armed = true;
    } else if (op == "complete") {
        if (std::shared_ptr<Sampler> up = g_active) up->Pick(true);
    } else if (op == "cancel") {
        if (std::shared_ptr<Sampler> up = g_active) up->Cancel(true);
    } else if (op == "disarm") {
        if (std::shared_ptr<Sampler> up = g_active) up->Drop();
        probe = Probe{};
    }
    EyedropperProbeState state;
    state.armed = probe.armed;
    state.presented = probe.presented;
    state.alive = !probe.last.expired();
    return state;
}

} // namespace magerie
