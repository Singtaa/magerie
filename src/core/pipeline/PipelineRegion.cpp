#include "pipeline/PipelineRegion.h"

#include <algorithm>
#include <cstdio>
#include <unordered_set>

namespace magerie {

PortId ShortPortId(const NodeId& nodeId, const PortId& portId) {
    const std::string prefix = nodeId + "-";
    return portId.size() > prefix.size() && portId.compare(0, prefix.size(), prefix) == 0
        ? portId.substr(prefix.size()) : portId;
}

namespace {

bool IsImageSlot(const GraphCore& inside, const PortId& port) {
    static const std::string kIn = "in-";
    if (port.size() <= kIn.size() || port.compare(0, kIn.size(), kIn) != 0) return false;
    auto node = inside.GetNode(port.substr(kIn.size()));
    if (!node.has_value()) return false;
    auto schema = inside.GetNodeTypeSchema(node->type);
    return schema.has_value() && !schema->inputs.empty() && schema->inputs.front().type == PortType::Image;
}

}  // namespace

std::vector<ExecuteRequest::VideoInput> FedVideoInputs(const NodeId& nodeId, const std::vector<NodePortOutput>& inputs,
                                                       const NodeTypeSchema& schema, const GraphCore* inside,
                                                       const std::vector<ConnectionData>& inbound) {
    // In the schema's order; a Subgraph's in its wires' (JS orders by slot).
    std::vector<PortId> imagePorts;
    if (inside) {
        for (const auto& c : inbound) {
            const PortId port = ShortPortId(nodeId, c.toPortId);
            if (IsImageSlot(*inside, port)) imagePorts.push_back(port);
        }
    } else {
        for (const auto& port : schema.inputs) {
            if (port.type == PortType::Image) imagePorts.push_back(port.id);
        }
    }
    std::vector<ExecuteRequest::VideoInput> fed;
    for (const auto& port : imagePorts) {
        const bool carriesVideo = std::any_of(inputs.begin(), inputs.end(), [&](const NodePortOutput& in) {
            return ShortPortId(nodeId, in.portId) == port && in.textureId.empty()
                && in.valueJson.find("\"tracks\"") != std::string::npos;
        });
        if (!carriesVideo) continue;
        for (const auto& c : inbound) {
            if (ShortPortId(nodeId, c.toPortId) != port) continue;
            fed.push_back({ c.toPortId, c.fromNodeId, c.fromPortId });
            break;
        }
    }
    return fed;
}

std::vector<ExecuteRequest::VideoInput> FollowerVideoInputs(const NodeId& nodeId, const NodeType& type,
                                                            const std::vector<NodePortOutput>& inputs,
                                                            const NodeTypeSchema& schema, const GraphCore* inside,
                                                            const std::vector<ConnectionData>& inbound, std::string& refusal) {
    auto fed = FedVideoInputs(nodeId, inputs, schema, inside, inbound);
    if (schema.followsInput) return fed;
    if (!fed.empty()) refusal = (schema.displayName.empty() ? type : schema.displayName) + " takes a picture, not a video. Wire an image into it.";
    return {};
}

RegionCopies::Copy* RegionCopies::For(const GraphCore& source, const std::vector<Pipeline::RegionBinding>& bindings,
                                      const NodeId& exitNodeId, const PortId& exitPortId) {
    std::string key = source.Id() + '\x1f' + exitNodeId + '\x1f' + ShortPortId(exitNodeId, exitPortId);
    for (const auto& b : bindings) key += '\x1f' + b.nodeId + '\x1f' + ShortPortId(b.nodeId, b.portId);
    // A copied Subgraph names its inside by the link id, which the content
    // hash leaves out (GraphCore.h): a step in and back out links the inside
    // anew, so the ids are folded in, or the copy would run a released graph.
    uint64_t hash = source.ContentHash();
    for (const auto& link : *source.LinkedSubgraphs()) hash = hash * 0x100000001b3ULL ^ std::hash<std::string>{}(link);
    auto found = _copies.find(key);
    if (found != _copies.end() && found->second.sourceHash == hash) return &found->second;

    std::unordered_set<NodeId> upstream{ exitNodeId };
    for (std::vector<NodeId> frontier{ exitNodeId }; !frontier.empty();) {
        std::vector<NodeId> next;
        for (const auto& id : frontier) {
            for (const auto& cid : source.ConnectionsToNode(id)) {
                auto c = source.GetConnection(cid);
                if (c.has_value() && upstream.insert(c->fromNodeId).second) next.push_back(c->fromNodeId);
            }
        }
        frontier = std::move(next);
    }
    std::unordered_set<NodeId> region;
    std::unordered_set<std::string> bound;
    std::vector<NodeId> frontier;
    for (const auto& b : bindings) {
        bound.insert(b.nodeId + '\x1f' + ShortPortId(b.nodeId, b.portId));
        if (upstream.count(b.nodeId) && region.insert(b.nodeId).second) frontier.push_back(b.nodeId);
    }
    while (!frontier.empty()) {
        std::vector<NodeId> next;
        for (const auto& id : frontier) {
            for (const auto& cid : source.ConnectionsFromNode(id)) {
                auto c = source.GetConnection(cid);
                if (c.has_value() && upstream.count(c->toNodeId) && region.insert(c->toNodeId).second) {
                    next.push_back(c->toNodeId);
                }
            }
        }
        frontier = std::move(next);
    }
    if (!region.count(exitNodeId)) return nullptr;

    Copy copy;
    copy.sourceHash = hash;
    copy.core = GraphCore::Create("region-" + std::to_string(++_seq));
    for (const auto& id : region) {
        auto n = source.GetNode(id);
        if (!n.has_value()) return nullptr;
        if (auto schema = source.GetNodeTypeSchema(n->type)) copy.core->RegisterNodeType(*schema);
        NodeData c = *n;
        c.id = CopyNodeId(id);
        c.exported = false;
        // Short port ids, as the wires below use (every executor and
        // GetNodeOutput take the short form).
        const std::string prefixed = "\"" + id + "-";
        for (size_t at = c.portsJson.find(prefixed); at != std::string::npos; at = c.portsJson.find(prefixed, at + 1)) {
            c.portsJson.replace(at, prefixed.size(), "\"");
        }
        if (!copy.core->AddNode(c)) return nullptr;
    }
    uint64_t wireSeq = 0;
    for (const auto& id : region) {
        for (const auto& cid : source.ConnectionsToNode(id)) {
            auto c = source.GetConnection(cid);
            if (!c.has_value()) continue;
            const PortId toPort = ShortPortId(id, c->toPortId);
            if (bound.count(id + '\x1f' + toPort)) continue;   // the frame comes in here
            if (!region.count(c->fromNodeId)) {
                copy.sideInputs.push_back({ CopyNodeId(id), toPort, c->fromNodeId, c->fromPortId });
                continue;
            }
            ConnectionData w;
            w.id = "region-wire-" + std::to_string(++wireSeq);
            w.fromNodeId = CopyNodeId(c->fromNodeId);
            w.fromPortId = ShortPortId(c->fromNodeId, c->fromPortId);
            w.toNodeId = CopyNodeId(id);
            w.toPortId = toPort;
            if (!copy.core->Connect(w).success) return nullptr;
        }
    }
    // A handful per board; a cap keeps a long session's edits from piling
    // up copies of regions gone from the board.
    constexpr size_t kMaxCopies = 64;
    if (found == _copies.end() && _copies.size() >= kMaxCopies) _copies.clear();
    Copy& kept = _copies[key];
    kept = std::move(copy);
    return &kept;
}

std::unordered_map<NodeId, std::vector<NodePortOutput>> RegionCopies::Injected(
    const Copy& copy, const std::vector<Pipeline::RegionBinding>& bindings, const BoardOutput& boardOutput) {
    std::unordered_map<NodeId, std::vector<NodePortOutput>> injected;
    for (const auto& b : bindings) {
        NodePortOutput slot;
        slot.portId = ShortPortId(b.nodeId, b.portId);
        if (!b.textureId.empty()) {
            slot.textureId = b.textureId;
            slot.byteSize  = static_cast<uint64_t>(b.width) * b.height * 4;
            // Sidecar dims, as RunFilterChildGraph's (#440).
            slot.valueJson = "{\"width\":" + std::to_string(b.width) +
                             ",\"height\":" + std::to_string(b.height) + "}";
        } else {
            char num[40];
            std::snprintf(num, sizeof num, "%.17g", b.number);
            slot.valueJson = num;
        }
        injected[CopyNodeId(b.nodeId)].push_back(std::move(slot));
    }
    for (const auto& s : copy.sideInputs) {
        auto value = boardOutput(s.fromNodeId, s.fromPortId);
        if (!value.has_value()) continue;
        NodePortOutput slot = *value;
        slot.portId = s.portId;
        injected[s.copyNodeId].push_back(std::move(slot));
    }
    return injected;
}

}  // namespace magerie
