#pragma once

// The pipeline binding's view of its scheduler: getSchedulerStats (epochs
// and slices so far), getActivity (a pass due or a slice running, for the
// agent's `wait`), and the test-only drivers that step it by hand
// (tickForTests, _submitSliceForTests, _holdSliceAtExecutorForTests).
// Internal to the pipeline binding (PipelineBindings.cpp registers it).

#include "scripting/JSRuntime.h"

namespace magerie {

class Pipeline;

// The native pipeline a JS handle names (its _pipelineId), or null.
Pipeline* PipelineOfHandle(JSContext* ctx, ::JSValue thisVal);

// Sets the scheduler methods on the handle prototype.
void RegisterPipelineSchedulerAPIs(JSContext* ctx, ::JSValue proto);

}  // namespace magerie
