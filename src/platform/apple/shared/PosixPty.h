#pragma once

#include "terminal/TerminalEngine.h"
#include <memory>

namespace magerie {

// A TerminalEngine over forkpty (PosixPty.cpp). main.mm installs it as
// PlatformServices' createTerminalEngine; each App makes its own.
std::unique_ptr<TerminalEngine> MakePosixTerminalEngine();

} // namespace magerie
