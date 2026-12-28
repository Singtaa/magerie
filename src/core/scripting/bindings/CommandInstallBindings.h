#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// magerie.commandLine: install / remove the `magerie` command on PATH (Mac
// only; absent on Windows, where the installer does it).
class CommandInstallBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
