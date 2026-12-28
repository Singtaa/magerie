#pragma once

#include "dialogs/DialogProvider.h"
#include <memory>

namespace magerie {

// NSAlert / NSOpenPanel / NSSavePanel / NSColorSampler behind DialogProvider.
// main.mm makes the one instance and installs it (runtime/PlatformServices.h).
std::unique_ptr<DialogProvider> MakeAppleDialogProvider();

} // namespace magerie
