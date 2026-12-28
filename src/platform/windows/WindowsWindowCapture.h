#pragma once

#include "app/App.h"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <string>

namespace magerie {

// The window as DWM composites it, behind App::SetWindowCaptureCallback
// (captureWindow / readWindowPixel / windowCoverage): PrintWindow with
// PW_RENDERFULLCONTENT, so the flip-model swap chain is in it, and a covered
// or off-screen part too. Cropped to the frame DWM shows
// (DWMWA_EXTENDED_FRAME_BOUNDS). pngPath empty: no file. Main thread.
bool CaptureWindowImage(HWND hwnd, const std::string& pngPath, WindowCapture* out);

} // namespace magerie
