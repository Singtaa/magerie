#pragma once

// The window's cursors (WindowsWindow.cpp): which OS cursor a style shows,
// and that cursor as an image for a Record Mode export, which draws the
// cursor into its frames (core/record/ExportCursor.h, #1135). One style map,
// so the cursor on screen and the cursor in the video are the same one.

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <string>

namespace magerie {

struct CursorImage;

// The system cursor (an IDC_* id) for a named style: "pointer" the hand,
// "text" the I-beam, and so on; the arrow for "default" and any name it does
// not know. "none" and the app's bitmap are the caller's.
LPCTSTR CursorIdForStyle(const std::string& style);

// The OS cursor for `style` at `scale` pixels a point (a point is 1/96 in):
// the cursor scheme's image at the system cursor size for that DPI, alpha
// premultiplied, hotspot in pixels from the top left. False when it cannot
// be drawn ("none", or GDI failed).
bool SystemCursorImage(const std::string& style, float scale, CursorImage* out);

}  // namespace magerie
