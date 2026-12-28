#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// magerie.record.*: Record Mode's take recorder (core/record/TakeRecorder.h),
// App's, read through BindingServices::takes.
class RecordBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerie);
};

}  // namespace magerie
