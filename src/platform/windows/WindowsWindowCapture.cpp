// Composited window capture (#922 M23), the Windows twin of Window.mm's
// MagerieCopyWindowImage callback.

#include "platform/windows/WindowsWindowCapture.h"
#include "os/WinString.h"
#include "renderer/PngEncoder.h"

#include <dwmapi.h>
#include <wtsapi32.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <vector>

namespace magerie {

namespace {

// A locked session: DWM stops composing the desktop, so every capture is stale.
bool SessionLocked() {
    WTSINFOEXW* info = nullptr;
    DWORD bytes = 0;
    if (!WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTSSessionInfoEx,
                                     reinterpret_cast<LPWSTR*>(&info), &bytes) || !info) {
        return false;
    }
    const bool locked = info->Level == 1 && info->Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK;
    WTSFreeMemory(info);
    return locked;
}

bool WriteFileBytes(const std::string& utf8Path, const std::vector<uint8_t>& bytes) {
    FILE* f = _wfopen(os::Utf8ToWide(utf8Path.c_str()).c_str(), L"wb");
    if (!f) return false;
    const bool ok = fwrite(bytes.data(), 1, bytes.size(), f) == bytes.size();
    return fclose(f) == 0 && ok;
}

} // namespace

bool CaptureWindowImage(HWND hwnd, const std::string& pngPath, WindowCapture* out) {
    if (!hwnd) return false;
    const char* unavailable = IsIconic(hwnd) ? "the window is minimized"
        : SessionLocked() ? "the screen is locked" : nullptr;
    if (unavailable) {
        if (out) out->unavailable = unavailable;
        return false;
    }
    RECT window = {};
    if (!GetWindowRect(hwnd, &window)) return false;
    RECT frame = window;
    if (FAILED(DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &frame, sizeof(frame)))) frame = window;
    const int ww = window.right - window.left, wh = window.bottom - window.top;
    const int x0 = std::clamp<int>(frame.left - window.left, 0, ww), y0 = std::clamp<int>(frame.top - window.top, 0, wh);
    const int x1 = std::clamp<int>(frame.right - window.left, x0, ww), y1 = std::clamp<int>(frame.bottom - window.top, y0, wh);
    const int w = x1 - x0, h = y1 - y0;
    if (w <= 0 || h <= 0) return false;

    BITMAPINFO bi = {};
    bi.bmiHeader.biSize = sizeof(bi.bmiHeader);
    bi.bmiHeader.biWidth = ww;
    bi.bmiHeader.biHeight = -wh;   // top row first
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    bi.bmiHeader.biCompression = BI_RGB;
    HDC screen = GetDC(nullptr);
    HDC mem = CreateCompatibleDC(screen);
    void* bits = nullptr;
    HBITMAP bmp = CreateDIBSection(mem, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);
    bool ok = false;
    std::vector<uint8_t> rgba;
    if (bmp && bits) {
        HGDIOBJ old = SelectObject(mem, bmp);
        ok = PrintWindow(hwnd, mem, PW_RENDERFULLCONTENT) != FALSE;
        GdiFlush();
        if (ok) {
            rgba.resize(static_cast<size_t>(w) * h * 4);
            const uint8_t* src = static_cast<const uint8_t*>(bits);
            for (int y = 0; y < h; y++) {
                const uint8_t* s = src + (static_cast<size_t>(y + y0) * ww + x0) * 4;
                uint8_t* d = rgba.data() + static_cast<size_t>(y) * w * 4;
                for (int x = 0; x < w; x++, s += 4, d += 4) {
                    d[0] = s[2]; d[1] = s[1]; d[2] = s[0]; d[3] = 255;   // unlayered, ALPHA_MODE_IGNORE: opaque; GDI alpha is junk
                }
            }
        }
        SelectObject(mem, old);
        DeleteObject(bmp);
    }
    DeleteDC(mem);
    ReleaseDC(nullptr, screen);
    if (!ok) return false;

    if (!pngPath.empty() && !WriteFileBytes(pngPath, EncodeRGBAToPng(rgba.data(), w, h))) return false;
    if (out) {
        out->width = w;
        out->height = h;
        out->wholeOnDisplay = true;   // PrintWindow draws all of it, on a display or not
        out->rgba = std::move(rgba);
    }
    return true;
}

} // namespace magerie
