#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// Registers `magerie.imaging.*` — synchronous CPU image-processing helpers
// for the AI ops' per-pixel pre/post stages (src/core/imaging/ImagingOps.h).
// Each call is a few ms at 512x512; runs on the JS thread. Invalid arguments
// (wrong types / mismatched lengths) return undefined so the JS caller can
// fall back to its own implementation.
class ImagingBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
