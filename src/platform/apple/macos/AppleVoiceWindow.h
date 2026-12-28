#pragma once

// The Mac's Voice Notes over another app's window (voice/VoiceWindow.h,
// docs/design/voice-notes-any-app.md section 12): ScreenCaptureKit's own
// window picker (so no general Screen Recording permission), Ctrl+Option+V
// as a Carbon hot key (press and release, no extra permission), the pill in a
// non-activating panel, and SCRecordingOutput for the window's video. Needs
// macOS 15.2; before that, the null one.

#include "voice/VoiceWindow.h"

#include <memory>

namespace magerie {

std::unique_ptr<IVoiceWindow> MakeAppleVoiceWindow();

} // namespace magerie
