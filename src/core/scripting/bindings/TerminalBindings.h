#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// magerie.terminal.* - JS surface over TerminalEngine (core/terminal/).
//
// Lifecycle control ONLY: create/resize/kill/status + a read-only debug text
// dump. There is deliberately NO write/input API here - input bytes originate
// exclusively from TerminalElement's native key path (see
// core/terminal/README.md, Security). Keep it that way.
class TerminalBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
