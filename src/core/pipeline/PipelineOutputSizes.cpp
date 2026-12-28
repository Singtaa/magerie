#include "pipeline/PipelineOutputSizes.h"

#include <algorithm>
#include <cmath>

namespace magerie {

void PipelineOutputSizes::Set(const NodeId& id, uint32_t w, uint32_t h) {
    if (id.empty()) return;
    if (w == 0 || h == 0) {
        perNode.erase(id);
        return;
    }
    perNode[id] = { w, h };
}

void PipelineOutputSizes::Clear(const NodeId& id) {
    if (!id.empty()) perNode.erase(id);
}

bool PipelineOutputSizes::SetWorkingScale(double scale) {
    if (!std::isfinite(scale) || scale <= 0.0) scale = 1.0;
    scale = std::min(scale, 1.0);
    if (scale == workingScale) return false;
    workingScale = scale;
    return true;
}

PipelineOutputSizes::Size PipelineOutputSizes::Resolve(const NodeId& id, const Size* frame) const {
    auto it = perNode.find(id);
    if (it == perNode.end() && frame != nullptr) return *frame;
    const Size size = it != perNode.end() ? it->second : defaultSize;
    if (workingScale >= 1.0) return size;
    auto scaled = [this](uint32_t v) {
        return std::max<uint32_t>(1, static_cast<uint32_t>(std::lround(v * workingScale)));
    };
    return { scaled(size.first), scaled(size.second) };
}

}  // namespace magerie
