#include "pipeline/PipelineNodeTypes.h"

#include <mutex>
#include <unordered_set>

namespace magerie {

namespace {
// Each list is set from the main thread and read by any slice.
struct TypeList {
    std::mutex mutex;
    std::unordered_set<std::string> types;
    bool Has(const std::string& type) {
        std::lock_guard<std::mutex> lock(mutex);
        return types.count(type) != 0;
    }
    void Set(const std::vector<std::string>& next) {
        std::lock_guard<std::mutex> lock(mutex);
        types = std::unordered_set<std::string>(next.begin(), next.end());
    }
};
TypeList g_ownState, g_sideEffect, g_labelReaders;
}  // namespace

void Pipeline::SetOwnStateTypes(const std::vector<std::string>& types) { g_ownState.Set(types); }
void Pipeline::SetLabelReaderTypes(const std::vector<std::string>& types) { g_labelReaders.Set(types); }
void Pipeline::SetSideEffectTypes(const std::vector<std::string>& types) { g_sideEffect.Set(types); }

namespace pipeline_types {

bool IsOwnStateType(const std::string& type) { return g_ownState.Has(type); }
bool HitServes(const std::string& type, const std::unordered_map<NodeId, std::string>& lastKeys, const NodeId& nodeId, const std::string& key) {
    if (!g_sideEffect.Has(type)) return true;
    const auto it = lastKeys.find(nodeId);
    return it != lastKeys.end() && it->second == key;
}

void AddInputSources(ExecuteRequest& req, const std::string& nodeType,
                     const std::function<std::vector<ConnectionData>()>& inbound,
                     const std::function<bool(const NodeId&, std::string& label, std::string& type)>& labelOf) {
    if (!g_labelReaders.Has(nodeType)) return;
    for (const auto& conn : inbound()) {
        ExecuteRequest::InputSource src;
        src.toPortId = conn.toPortId;
        if (labelOf(conn.fromNodeId, src.label, src.type)) req.inputSources.push_back(std::move(src));
    }
}

}  // namespace pipeline_types
}  // namespace magerie
