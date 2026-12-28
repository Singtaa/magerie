#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// Registers `magerie.effect.*` (docs/design/effect-node.md, E1): Effect
// nodes' effects (src/core/effect/), their ops, dump, saved JSON, undo
// captures and the simulated particles. A failed call returns null / false
// and leaves its reason for `lastError()`. Declarations:
// js/src/magerie-effect.d.ts.
class EffectBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
