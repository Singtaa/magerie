#pragma once

#include "video/IVideoEngine.h"
#include <memory>

namespace magerie {

// AVFoundation behind IVideoEngine (AppleVideoEngine.mm). main.mm installs it
// as PlatformServices' createVideoEngine; each App makes its own.
std::unique_ptr<IVideoEngine> MakeAppleVideoEngine(IRenderer* renderer, TextureRegistry* textures);

} // namespace magerie
