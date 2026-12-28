#pragma once

// The window's own video, for a replay's export (core/record/WindowVideo.h):
// ScreenCaptureKit on this window into AVAssetWriter. A process may capture
// its own windows with no Screen Recording permission
// (getCurrentProcessShareableContent, macOS 14.4), and a window filter
// carries no OS cursor: the app draws the take's.

#include "record/Record.h"

#include <memory>

namespace magerie {

// `window` is the NSWindow*, not owned; it outlives the capture's App.
std::unique_ptr<IWindowVideoCapture> MakeAppleWindowVideo(void* window);

}  // namespace magerie
