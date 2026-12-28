#pragma once

// The size each node's picture is made at. The JS shim pushes a node's own
// size (its Width and Height, else an upstream one); a node without one gets
// the default. The graph's Working Size (js/src/pipeline/workingSize.ts)
// multiplies either. A value type: the pipeline holds one under its state
// lock and copies it whole into each epoch, so a mid-epoch resize cannot
// tear one frame across two sizes (AGR P5.2).

#include "pipeline/Pipeline.h"

#include <cstdint>
#include <unordered_map>
#include <utility>

namespace magerie {

struct PipelineOutputSizes {
    using Size = std::pair<uint32_t, uint32_t>;

    Size defaultSize { 1024, 1024 };
    std::unordered_map<NodeId, Size> perNode;
    double workingScale = 1.0;

    // A node's own size; 0 in either clears it.
    void Set(const NodeId& id, uint32_t w, uint32_t h);
    void Clear(const NodeId& id);
    // Clamped to (0, 1]: anything else is Full. False when unchanged.
    bool SetWorkingScale(double scale);
    // The size `id` is made at: its own, else the default, times the Working
    // Size (rounded, at least 1 px). In a filter child run (#455) `frame` is
    // the video frame, which replaces the default and is never scaled: it is
    // the size the frame is composed at.
    Size Resolve(const NodeId& id, const Size* frame) const;
};

}  // namespace magerie
