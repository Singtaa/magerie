#pragma once

#include <cstdint>
#include <cstdlib>

namespace magerie {

// MAGERIE_UPDATE_SPIKE_US, read once: App::Update prints an [UPDATE-SPIKE]
// phase line and App::Render a [RENDER-SPIKE] line for any Update or frame
// render at or over it, so a frame's cost reads as both lines. 0 when unset
// (the spike logs are off).
inline int64_t SpikeThresholdUs() {
    static const int64_t s_us = []() {
        const char* env = std::getenv("MAGERIE_UPDATE_SPIKE_US");
        if (!env || !*env) return INT64_C(0);
        int64_t v = std::atoll(env);
        return v > 0 ? v : INT64_C(0);
    }();
    return s_us;
}

}  // namespace magerie
