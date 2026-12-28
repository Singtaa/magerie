#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

class CryptoBindings {
public:
    // Register crypto utilities on the magerie namespace as magerie.crypto.*
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
