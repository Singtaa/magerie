#pragma once

// What one node dispatch reads (Pipeline.cpp, internal): the graph it reads
// (GraphView) and, inside a Subgraph or a filter run, the interior's context
// (SubgraphContext). Types only; the scheduler that threads them stays in
// Pipeline.cpp.

#include "pipeline/Pipeline.h"
#include "graph/GraphCore.h"

#include <cstdint>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

// Read surface for an execute pass (AGR P3). An epoch slice reads the
// immutable GraphPipelineSnapshot captured at epoch start; the sync
// pass (Execute/ExecuteNowForTests) and async-settle re-derivation
// (CompleteAsyncNode) read the live GraphCore. One abstraction so
// PrepareDispatch/ProcessNode can't accidentally mix the two.
struct GraphView {
    const GraphPipelineSnapshot* snap = nullptr;
    const GraphCore*             live = nullptr;

    std::optional<NodeData> GetNode(const NodeId& id) const {
        if (snap) {
            auto it = snap->nodes.find(id);
            if (it == snap->nodes.end()) return std::nullopt;
            return it->second;
        }
        return live ? live->GetNode(id) : std::nullopt;
    }

    // A node's label and type (no params copy): a label reader's
    // inputSources (PipelineNodeTypes AddInputSources).
    bool GetNodeLabel(const NodeId& id, std::string& label, std::string& type) const {
        if (!snap) return live && live->GetNodeLabel(id, label, type);
        auto it = snap->nodes.find(id);
        if (it == snap->nodes.end()) return false;
        label = it->second.label, type = it->second.type;
        return true;
    }

    std::vector<ConnectionData> InboundConnections(const NodeId& id) const {
        if (snap) {
            auto it = snap->inboundByNode.find(id);
            return (it == snap->inboundByNode.end())
                ? std::vector<ConnectionData>{} : it->second;
        }
        std::vector<ConnectionData> out;
        if (!live) return out;
        const auto cids = live->ConnectionsToNode(id);
        out.reserve(cids.size());
        for (const auto& cid : cids) {
            auto c = live->GetConnection(cid);
            if (c.has_value()) out.push_back(std::move(*c));
        }
        return out;
    }
};

// Re-entrant subgraph execution context (AGR P5.1.2). Threaded into
// ProcessNode/PrepareDispatch when the scheduler re-enters a child
// GraphCore to run a subgraph node's interior. Carries the external
// inputs to inject into exported-input interior nodes, keyed by bare
// interior node id. An exported-input primitive has no inbound
// connection inside the child graph, so the value wired to the parent
// subgraph node's `in-<interiorId>` port is merged in here instead.
// nullptr on every root-level (non-subgraph) dispatch: one pointer
// null-check is the entire hot-path cost.
struct SubgraphContext {
    const std::unordered_map<NodeId, std::vector<NodePortOutput>>* injected = nullptr;
    // Non-zero only for image-layer filter runs (RunFilterChildGraph). Folded
    // into the injected-input cache key so a fresh call re-keys the interior:
    // the filter input is a paint texture the canvas mutates IN PLACE (stable
    // id), so without this the child-graph cache returns the stale result from
    // the first run. Zero on subgraph re-entry, which caches normally.
    uint64_t injectEpoch = 0;
    // Interior time override (#455 / #419 V3a): when set, THIS child run's
    // executors see this time instead of the global clock - the ClipClock for
    // live clip filters and freeze bakes (trims/splits/speed behave like
    // footage). Rides the walk context, so concurrent main-graph execution
    // and normal subgraph re-entry are untouched. The per-call filter epoch
    // already re-keys + evicts interiors, so no time-keyed caching is needed.
    bool hasTimeOverride = false;
    double timeOverride = 0.0;
    // Filter frame size (#455 follow-up): interiors WITHOUT a per-node size
    // override resolve to the injected FRAME dimensions instead of the
    // document default, so auto-sized generators (Noise etc.) fill the video
    // frame at any dimension. Explicit per-node sizes still win.
    bool hasFrameSize = false;
    uint32_t frameW = 0;
    uint32_t frameH = 0;
    // True for FILTER-style child runs (RunFilterChildGraph /
    // RunTransitionChildGraph), false for ordinary subgraph re-entry (#462).
    // Forwarded to ExecuteRequest::isFilterInterior; see the comment there.
    bool isFilterInterior = false;
    // The board path of the Subgraph whose interior this is (#874): wrapper
    // ids from the root board, joined by InteriorTable::kPathSep. Empty inside a
    // filter, transition or signal run, at every depth: only the board's own
    // pass writes the interior table.
    std::string boardPath;
    // Fix D (#438 finding #0): set true when an interior node is reached
    // OFF-MAIN on a cache MISS. Off-main the interior's JS executor
    // trampolines to the main thread and parks; the wrapper's synchronous
    // collect can't see that result, and the parked interior's settle can't
    // re-collect the wrapper (CompleteAsyncNode keys settles against the ROOT
    // graph). Rather than park interiors off-main, the walk sets this so
    // ExecuteSubgraphReentrantly abandons and re-dispatches the wrapper on
    // main, where interior executors drain synchronously. Warm interiors
    // cache-hit before the dispatch point and never set this, so the
    // steady-state off-main fast lane keeps zero main hops. `mutable` so the
    // walk can set it through the `const SubgraphContext*` it carries.
    mutable bool coldOffMain = false;
};

} // namespace magerie
