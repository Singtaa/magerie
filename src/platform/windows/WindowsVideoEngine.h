#pragma once

#include "video/IVideoEngine.h"
#include <memory>

namespace magerie {

// Media Foundation + WASAPI behind IVideoEngine (WindowsVideoEngine.cpp).
// WinMain installs it as PlatformServices' createVideoEngine; each App makes
// its own.
std::unique_ptr<IVideoEngine> MakeWindowsVideoEngine(IRenderer* renderer, TextureRegistry* textures);

// TEST ONLY (#762). A playback output stream that loses its device, and a
// machine with no default output device, without touching the real ones.
// WinMain reaches these through WM_MAGERIE_TEST_INPUT, which only a --test
// run handles.

// Every playback output stream open now reports AUDCLNT_E_DEVICE_INVALIDATED
// from its next call on, as when its device is unplugged or disabled. Streams
// opened afterwards are healthy.
void InvalidateVideoOutputsForTests();

// While set, opening a playback output finds no default render endpoint.
void SetVideoOutputDeviceMissingForTests(bool missing);

} // namespace magerie
