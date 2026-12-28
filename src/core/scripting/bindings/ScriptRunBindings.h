#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// magerie.script.run: a build script in a JS context of its own
// (docs/design/3d-pipeline.md section 5.4). The context is made for the run
// and dropped after it. It holds the language and one native function, which
// hands two strings to the app's `host` callback and returns the string it
// answers with. No object crosses, so nothing in the script leads back to the
// app's globals or to a native binding.
class ScriptRunBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
