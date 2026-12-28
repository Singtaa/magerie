#pragma once

// A filter fed a video (#1060, docs/filters-on-video-design.md). Native
// flags it (FedVideoInputs) and JS lowers it to "run this board region on
// each frame"; the frame service calls Pipeline::RunRegion per frame. Board
// nodes share the scheduler's per-node state with the board's own pass, so a
// region runs on a private copy of its nodes under `<id>~region` ids. This
// unit finds the fed inputs and builds the copies and what a run injects;
// Pipeline.cpp runs them through its child-run contract.

#include "graph/GraphCore.h"
#include "pipeline/Pipeline.h"

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

// `<nodeId>-<port>` to `<port>`; a short id passes through.
PortId ShortPortId(const NodeId& nodeId, const PortId& portId);

// A follower's image inputs that carry a video, with their wires: a video's
// slot is descriptor JSON (a `tracks` array) with no texture, and an image's
// sidecar never has one. A linked Subgraph (`inside`, its child graph) has no
// schema ports: its slot `in-<interiorId>` is an image slot when that inside
// node takes an image first, as an exported Image does. Empty when none does.
std::vector<ExecuteRequest::VideoInput> FedVideoInputs(const NodeId& nodeId, const std::vector<NodePortOutput>& inputs,
                                                       const NodeTypeSchema& schema, const GraphCore* inside,
                                                       const std::vector<ConnectionData>& inbound);

// FedVideoInputs for a follower. A node that does not follow takes none, and
// when an image input carries a video anyway (a wire an older board kept; a
// new one is refused at connect), `refusal` says by name what it takes
// (port review B4b): a message on the node, not a silent blank.
std::vector<ExecuteRequest::VideoInput> FollowerVideoInputs(const NodeId& nodeId, const NodeType& type,
                                                            const std::vector<NodePortOutput>& inputs,
                                                            const NodeTypeSchema& schema, const GraphCore* inside,
                                                            const std::vector<ConnectionData>& inbound, std::string& refusal);

class RegionCopies {
public:
    // A region's copy: its nodes with short port ids, the wires among them,
    // and the wires that enter it from outside (side inputs, injected with
    // the board's value each run).
    struct Copy {
        uint64_t sourceHash = 0;
        std::unique_ptr<GraphCore> core;
        struct SideInput {
            NodeId copyNodeId;
            PortId portId;
            NodeId fromNodeId;
            PortId fromPortId;
        };
        std::vector<SideInput> sideInputs;
    };
    using BoardOutput = std::function<std::optional<NodePortOutput>(const NodeId&, const PortId&)>;

    static NodeId CopyNodeId(const NodeId& id) { return id + "~region"; }

    // The copy of the region from the bindings to the exit: the nodes the
    // exit reads from, itself included, that a binding reaches. Rebuilt when
    // the source's content hash changed (an edit to a region node's params
    // is one) or a Subgraph in it links a new inside. Null when the exit is
    // not in it.
    Copy* For(const GraphCore& source, const std::vector<Pipeline::RegionBinding>& bindings,
              const NodeId& exitNodeId, const PortId& exitPortId);

    // What a run injects: the frame (or number) at each binding, the board's
    // value on each side input.
    static std::unordered_map<NodeId, std::vector<NodePortOutput>> Injected(
        const Copy& copy, const std::vector<Pipeline::RegionBinding>& bindings, const BoardOutput& boardOutput);

private:
    std::unordered_map<std::string, Copy> _copies;
    uint64_t _seq = 0;
};

}  // namespace magerie
