// PipelineRegistry (declared in Pipeline.h): the live pipelines by id.

#include "pipeline/Pipeline.h"

#include <memory>
#include <string>
#include <unordered_map>

namespace magerie {

struct PipelineRegistry::Impl {
    std::unordered_map<PipelineId, std::unique_ptr<Pipeline>> pipelines;
    uint64_t nextSeq = 1;
};

PipelineRegistry::PipelineRegistry() : _impl(std::make_unique<Impl>()) {}
PipelineRegistry::~PipelineRegistry() = default;

Pipeline* PipelineRegistry::Create(const PipelineConfig& config) {
    if (!_impl) return nullptr;
    PipelineId id = "pipeline-" + std::to_string(_impl->nextSeq++);
    auto pipe = Pipeline::Create(id, config);
    if (!pipe) return nullptr;
    Pipeline* raw = pipe.get();
    _impl->pipelines[id] = std::move(pipe);
    return raw;
}

Pipeline* PipelineRegistry::Register(std::unique_ptr<Pipeline> pipe) {
    if (!_impl || !pipe) return nullptr;
    PipelineId id = pipe->Id();
    if (id.empty()) return nullptr;
    if (_impl->pipelines.find(id) != _impl->pipelines.end()) return nullptr;
    Pipeline* raw = pipe.get();
    _impl->pipelines[id] = std::move(pipe);
    return raw;
}

Pipeline* PipelineRegistry::Get(const PipelineId& id) {
    if (!_impl) return nullptr;
    auto it = _impl->pipelines.find(id);
    return (it == _impl->pipelines.end()) ? nullptr : it->second.get();
}
const Pipeline* PipelineRegistry::Get(const PipelineId& id) const {
    if (!_impl) return nullptr;
    auto it = _impl->pipelines.find(id);
    return (it == _impl->pipelines.end()) ? nullptr : it->second.get();
}

bool PipelineRegistry::Release(const PipelineId& id) {
    if (!_impl) return false;
    auto it = _impl->pipelines.find(id);
    if (it == _impl->pipelines.end()) return false;
    _impl->pipelines.erase(it);
    return true;
}

void PipelineRegistry::ForEach(const std::function<void(Pipeline&)>& fn) {
    if (!_impl || !fn) return;
    for (auto& kv : _impl->pipelines) {
        if (kv.second) fn(*kv.second);
    }
}

size_t PipelineRegistry::Size() const {
    return _impl ? _impl->pipelines.size() : 0;
}

} // namespace magerie
