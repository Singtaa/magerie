#pragma once

// The node types the JS node registry names for every pipeline, one list
// each: own-state types (Pipeline::SetOwnStateTypes, a node's id in its
// cache key), side-effect types (Pipeline::SetSideEffectTypes, a hit only on
// its own last key) and label readers (Pipeline::SetLabelReaderTypes, its
// wired inputs' source labels on its request). Pipeline.cpp reads them at key
// building and at dispatch.

#include "graph/GraphCore.h"
#include "pipeline/Pipeline.h"

#include <functional>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie::pipeline_types {

bool IsOwnStateType(const std::string& type);

// Whether a cache entry under `key` may answer node `nodeId` of `type`,
// `lastKeys` each node's last run's key: any entry for most types; for a
// side-effect type (SetSideEffectTypes) only its own last run's key, since
// its work is on state by its id that an older entry does not bring back
// (#1431).
bool HitServes(const std::string& type, const std::unordered_map<NodeId, std::string>& lastKeys, const NodeId& nodeId, const std::string& key);

// A label reader's request gets each wired input's source label and type
// (`ExecuteRequest::inputSources`); any other type's is left as it is, and
// `inbound` is not called.
void AddInputSources(ExecuteRequest& req, const std::string& nodeType,
                     const std::function<std::vector<ConnectionData>()>& inbound,
                     const std::function<bool(const NodeId&, std::string& label, std::string& type)>& labelOf);

}  // namespace magerie::pipeline_types
