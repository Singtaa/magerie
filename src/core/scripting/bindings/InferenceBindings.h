#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// Registers `magerie.inference.*`, the on-device inference runtime surface
// (#359). load/predict run async on the TaskQueue; describe/unload/isAvailable
// are synchronous. No per-App state: the TaskQueue completion owns the JS
// callback for its lifetime.
class InferenceBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
