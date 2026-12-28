#pragma once

// The window's own video, for a Record Mode export (core/record/WindowVideo.h,
// docs/design/record-mode.md section 5): Windows.Graphics.Capture on the
// app's HWND into a Media Foundation sink writer, H.264 frames encoded on the
// GPU and the app's sound (WindowsAppSound.h) as AAC, one .mp4. The Mac's twin
// is platform/apple/macos/AppleWindowVideo.mm.

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include "record/WindowVideo.h"

#include <memory>

namespace magerie {

std::unique_ptr<IWindowVideoCapture> MakeWindowsWindowVideo(HWND hwnd);

}  // namespace magerie
