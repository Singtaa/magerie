#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// magerie.power.* - read-only views of core/power/: which long jobs (exports,
// renders, proxies, add-on downloads) are running, so the agent server's
// `wait` can name the one it is still waiting on.
class PowerBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
