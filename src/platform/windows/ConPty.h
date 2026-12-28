#pragma once

#include "terminal/TerminalEngine.h"
#include <memory>

namespace magerie {

// A TerminalEngine over the Windows pseudoconsole (ConPty.cpp). WinMain
// installs it as PlatformServices' createTerminalEngine; each App makes its
// own.
std::unique_ptr<TerminalEngine> MakeConPtyTerminalEngine();

} // namespace magerie
