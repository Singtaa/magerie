#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// magerie.video.* — JS surface over IVideoEngine (core/video/).
//
// Stateless bindings: the engine is owned by App. One-shot async callbacks
// (probe/thumbnail) are rooted with JS_DupValue and released inside the
// TaskQueue completion (same lifetime model as gpu.loadImageFromBytesAsync).
// createProxy roots two callbacks (onProgress + onDone) and releases both when
// the one-shot onDone fires — see the createProxy body for the ordering note.
class VideoBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
