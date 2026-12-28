#include "platform/windows/WindowsCursorImages.h"

#include "record/ExportCursor.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace magerie {

LPCTSTR CursorIdForStyle(const std::string& style) {
    if (style == "pointer" || style == "grab") return IDC_HAND;
    if (style == "text") return IDC_IBEAM;
    if (style == "move" || style == "grabbing") return IDC_SIZEALL;
    if (style == "crosshair") return IDC_CROSS;
    if (style == "not-allowed") return IDC_NO;
    if (style == "col-resize" || style == "ew-resize" || style == "e-resize" || style == "w-resize") return IDC_SIZEWE;
    if (style == "row-resize" || style == "ns-resize" || style == "n-resize" || style == "s-resize") return IDC_SIZENS;
    if (style == "wait") return IDC_WAIT;
    if (style == "help") return IDC_HELP;
    return IDC_ARROW;
}

namespace {

// The cursor drawn by GDI over one flat background, BGRA top-down rows.
bool DrawOver(HDC screen, HCURSOR cursor, int w, int h, uint8_t background, std::vector<uint8_t>* out) {
    BITMAPINFO bi = {};
    bi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bi.bmiHeader.biWidth = w;
    bi.bmiHeader.biHeight = -h;  // top-down
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    bi.bmiHeader.biCompression = BI_RGB;
    void* bits = nullptr;
    HBITMAP dib = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);
    if (!dib || !bits) return false;
    HDC dc = CreateCompatibleDC(screen);
    bool ok = dc != nullptr;
    if (ok) {
        HGDIOBJ old = SelectObject(dc, dib);
        std::fill_n(static_cast<uint8_t*>(bits), static_cast<size_t>(w) * h * 4, background);
        ok = DrawIconEx(dc, 0, 0, cursor, w, h, 0, nullptr, DI_NORMAL) != FALSE;
        GdiFlush();
        if (ok) out->assign(static_cast<uint8_t*>(bits), static_cast<uint8_t*>(bits) + static_cast<size_t>(w) * h * 4);
        SelectObject(dc, old);
        DeleteDC(dc);
    }
    DeleteObject(dib);
    return ok;
}

}  // namespace

bool SystemCursorImage(const std::string& style, float scale, CursorImage* out) {
    if (!out || style == "none" || !(scale > 0)) return false;
    HCURSOR shared = LoadCursor(nullptr, CursorIdForStyle(style));
    if (!shared) return false;
    // The system cursor size at this scale's DPI (the Settings cursor size
    // included), from the cursor's own resource, not the 96 DPI copy stretched.
    const UINT dpi = static_cast<UINT>(std::lround(96.0 * scale));
    const int asked = GetSystemMetricsForDpi(SM_CXCURSOR, dpi);
    HCURSOR sized = asked > 0 ? static_cast<HCURSOR>(CopyImage(shared, IMAGE_CURSOR, asked, asked, LR_COPYFROMRESOURCE)) : nullptr;
    HCURSOR cursor = sized ? sized : shared;

    ICONINFO info = {};
    if (!GetIconInfo(cursor, &info)) {
        if (sized) DestroyCursor(sized);
        return false;
    }
    BITMAP bm = {};
    int w = 0, h = 0;
    if (info.hbmColor && GetObject(info.hbmColor, sizeof(bm), &bm)) {
        w = bm.bmWidth;
        h = bm.bmHeight;
    } else if (info.hbmMask && GetObject(info.hbmMask, sizeof(bm), &bm)) {
        w = bm.bmWidth;
        h = bm.bmHeight / 2;  // a monochrome cursor: the AND mask over the XOR mask
    }
    const float hotX = static_cast<float>(info.xHotspot), hotY = static_cast<float>(info.yHotspot);
    if (info.hbmColor) DeleteObject(info.hbmColor);
    if (info.hbmMask) DeleteObject(info.hbmMask);

    // Over black and over white: what changes between the two is the
    // coverage, what is over black the premultiplied colour. An inverting
    // (XOR) pixel comes out white, as it shows over the app's dark UI.
    std::vector<uint8_t> overBlack, overWhite;
    HDC screen = GetDC(nullptr);
    const bool drawn = w > 0 && h > 0 && screen && DrawOver(screen, cursor, w, h, 0, &overBlack) && DrawOver(screen, cursor, w, h, 255, &overWhite);
    if (screen) ReleaseDC(nullptr, screen);
    if (sized) DestroyCursor(sized);
    if (!drawn) return false;

    out->rgba.assign(static_cast<size_t>(w) * h * 4, 0);
    for (size_t i = 0, n = static_cast<size_t>(w) * h; i < n; i++) {
        const uint8_t* b = &overBlack[i * 4];
        const uint8_t* wh = &overWhite[i * 4];
        const int through = (wh[0] - b[0] + wh[1] - b[1] + wh[2] - b[2]) / 3;
        const int a = std::clamp(255 - through, 0, 255);
        uint8_t* o = &out->rgba[i * 4];
        o[0] = static_cast<uint8_t>(std::min<int>(b[2], a));
        o[1] = static_cast<uint8_t>(std::min<int>(b[1], a));
        o[2] = static_cast<uint8_t>(std::min<int>(b[0], a));
        o[3] = static_cast<uint8_t>(a);
    }
    out->premultiplied = true;
    out->width = w;
    out->height = h;
    out->hotX = hotX;
    out->hotY = hotY;
    // A cursor GDI would not resize is its own size: its scale follows.
    out->scale = asked > 0 && w != asked ? scale * static_cast<float>(w) / static_cast<float>(asked) : scale;
    return true;
}

}  // namespace magerie
