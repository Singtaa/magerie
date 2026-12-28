#include "graph/GraphCore.h"

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <functional>
#include <mutex>
#include <queue>
#include <stack>
#include <unordered_map>
#include <unordered_set>
#include <utility>

namespace magerie {

namespace {

// Helper: O(1) erase by value from a vector (swap-and-pop).
// Preserves no order; we use it for the by-target/by-source index
// vectors where iteration order is "insertion order *of currently-
// present items*" — we accept that removing one entry reshuffles the
// tail. The few consumers that need a deterministic enumeration
// (`ListConnectionIds`) iterate the connection-order vector instead.
template <class T>
bool SwapPopErase(std::vector<T>& v, const T& value) {
    for (size_t i = 0; i < v.size(); ++i) {
        if (v[i] == value) {
            v[i] = std::move(v.back());
            v.pop_back();
            return true;
        }
    }
    return false;
}

}  // namespace

// GraphCoreImpl
//
// PIMPL'd internals. Owns all node + connection state, derived
// indices, schema table, and the change callback. Methods on
// `GraphCore` forward to here.

struct GraphCoreImpl {
    GraphId id;

    // Primary storage. `nodes` / `connections` are the source of
    // truth; `nodeOrder` / `connectionOrder` give stable iteration
    // order matching JS-side insertion order (matches the `.mage`
    // round-trip expectation).
    std::unordered_map<NodeId, NodeData>             nodes;
    std::unordered_map<ConnectionId, ConnectionData> connections;
    std::vector<NodeId>       nodeOrder;
    std::vector<ConnectionId> connectionOrder;

    // `nodeOrder` / `connectionOrder` resolved to their entries, so a walk
    // of the whole graph (ForEachNode, the snapshots, RepublishContent)
    // finds each entry by position, not by a hash lookup. Built on first use
    // after a mutation; every mutation of the maps or the orders goes
    // through InvalidateCaches, which drops them. An entry's address holds
    // until it is erased (unordered_map nodes never move). nullptr where an
    // id has no entry, so index i still matches nodeOrder[i].
    mutable std::vector<const NodeData*>       nodesInOrder;
    mutable std::vector<const ConnectionData*> connectionsInOrder;
    mutable bool nodesInOrderValid = false;
    mutable bool connectionsInOrderValid = false;
    const std::vector<const NodeData*>& NodesInOrder() const {
        if (!nodesInOrderValid || nodesInOrder.size() != nodeOrder.size()) {
            nodesInOrder.clear();
            nodesInOrder.reserve(nodeOrder.size());
            for (const auto& id : nodeOrder) {
                auto it = nodes.find(id);
                nodesInOrder.push_back(it != nodes.end() ? &it->second : nullptr);
            }
            nodesInOrderValid = true;
        }
        return nodesInOrder;
    }
    const std::vector<const ConnectionData*>& ConnectionsInOrder() const {
        if (!connectionsInOrderValid || connectionsInOrder.size() != connectionOrder.size()) {
            connectionsInOrder.clear();
            connectionsInOrder.reserve(connectionOrder.size());
            for (const auto& id : connectionOrder) {
                auto it = connections.find(id);
                connectionsInOrder.push_back(it != connections.end() ? &it->second : nullptr);
            }
            connectionsInOrderValid = true;
        }
        return connectionsInOrder;
    }

    // G1 indices (always maintained)
    // Per-node connection lookups. Updated on Connect / Disconnect /
    // RemoveNode. Vectors hold ConnectionIds in insertion order; the
    // SwapPopErase removes reshuffle the tail.
    std::unordered_map<NodeId, std::vector<ConnectionId>> connsToNode;
    std::unordered_map<NodeId, std::vector<ConnectionId>> connsFromNode;

    // G2 indices (transitive: derived from G1 on demand)
    // Cache invalidated on any topology mutation (Connect /
    // Disconnect / AddNode / RemoveNode / SetGraph). The next query
    // rebuilds and caches.
    mutable bool                                                          adjacencyCacheValid = false;
    mutable std::unordered_map<NodeId, std::vector<NodeId>>               downstreamTransitive;
    mutable std::unordered_map<NodeId, std::vector<NodeId>>               upstreamTransitive;
    mutable std::unordered_map<NodeId, std::vector<NodeId>>               downstreamDirect;
    mutable std::unordered_map<NodeId, std::vector<NodeId>>               upstreamDirect;
    mutable bool                                                          topoOrderValid = false;
    mutable std::vector<NodeId>                                           topoOrder;
    mutable bool                                                          topoHasCycle = false;

    // Cached filter-subgraph time dependency. The JS-side
    // Conservative overestimate of the JS-side
    // `filterTimeDependentNodeIds` set: any node whose upstream
    // transitive closure contains a time-dependent node.
    // Invalidated on mutation; recomputed on first
    // HasUpstreamTimeDependent call.
    mutable bool                                                          filterTimeCacheValid = false;
    mutable std::unordered_set<NodeId>                                    filterTimeDependentNodes;

    // G3 validation table
    std::unordered_map<NodeType, NodeTypeSchema> schemas;

    // G4 subscription
    GraphCore::ChangeCallback changeCallback;
    // The registry's observer, shared by every graph it holds (GraphRegistry::SetObserver).
    std::shared_ptr<GraphRegistry::Observer> observer;
    // While SetGraph runs, suppress per-event dispatch and emit a
    // single BulkChange at the end. Also used for ReplaceConnection
    // (one event per atomic swap).
    int suppressEvents = 0;

    void InvalidateCaches() {
        adjacencyCacheValid  = false;
        topoOrderValid       = false;
        filterTimeCacheValid = false;
        nodesInOrderValid = false;
        connectionsInOrderValid = false;
        // Every topology-affecting mutation funnels through here —
        // the generation counter rides along (AGR P2.2a).
        topologyGeneration++;
    }
    uint64_t topologyGeneration = 0;

    // GraphCore::ContentHash: the XOR of one hash per node and one per
    // connection, so a mutation folds in only what it changed. A node's
    // hash includes its id, so two identical nodes never cancel. Written on
    // the owning thread, one store per mutation.
    std::atomic<uint64_t> contentHash{0};
    // Each node's term of contentHash, in nodeOrder, as the last SetGraph
    // computed them; emptied by the next mutation, after which ForEachNode
    // hashes each node itself.
    std::vector<uint64_t> contentByOrder;
    mutable std::mutex linksMu;
    std::shared_ptr<const std::vector<GraphId>> linkedSubgraphs = std::make_shared<const std::vector<GraphId>>();

    static uint64_t Mix(uint64_t h, uint64_t v) {
        h ^= v + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
        h ^= h >> 30; h *= 0xbf58476d1ce4e5b9ULL;
        h ^= h >> 27; h *= 0x94d049bb133111ebULL;
        h ^= h >> 31;
        return h;
    }
    static uint64_t Str(const std::string& s) { return static_cast<uint64_t>(std::hash<std::string>{}(s)); }
    static uint64_t NodeContent(const NodeData& n) {
        uint64_t h = Mix(0x6e6f6465ULL, Str(n.id));
        h = Mix(h, Str(n.type));
        h = Mix(h, Str(n.paramsJson));
        h = Mix(h, Str(n.portsJson));
        h = Mix(h, n.exported ? 1 : 2);
        return Mix(h, Str(n.instanceOf));
    }
    static uint64_t ConnContent(const ConnectionData& c) {
        uint64_t h = Mix(0x636f6e6eULL, Str(c.fromNodeId));
        h = Mix(h, Str(c.fromPortId));
        h = Mix(h, Str(c.toNodeId));
        return Mix(h, Str(c.toPortId));
    }
    void FoldContent(uint64_t delta) {
        contentByOrder.clear();
        if (delta == 0) return;
        contentHash.store(contentHash.load(std::memory_order_relaxed) ^ delta, std::memory_order_release);
    }
    void RepublishContent() {
        uint64_t h = 0;
        contentByOrder.clear();
        contentByOrder.reserve(nodeOrder.size());
        for (const NodeData* n : NodesInOrder()) {
            const uint64_t c = n ? NodeContent(*n) : 0;
            contentByOrder.push_back(c);
            h ^= c;
        }
        for (const ConnectionData* c : ConnectionsInOrder()) {
            if (c) h ^= ConnContent(*c);
        }
        contentHash.store(h, std::memory_order_release);
        RepublishLinks();
    }
    void RepublishLinks() {
        std::vector<GraphId> links;
        for (const auto& kv : nodes) {
            if (!kv.second.subgraph.empty()) links.push_back(kv.second.subgraph);
        }
        std::sort(links.begin(), links.end());
        auto next = std::make_shared<const std::vector<GraphId>>(std::move(links));
        std::lock_guard<std::mutex> lock(linksMu);
        linkedSubgraphs = std::move(next);
    }

    void Emit(const GraphChangeEvent& ev) {
        if (suppressEvents > 0) return;
        if (observer && *observer) (*observer)(id, ev);
        if (changeCallback) changeCallback(ev);
    }

    // Build direct adjacency from connections. Called by
    // EnsureAdjacency on demand.
    void RebuildDirectAdjacency() const {
        downstreamDirect.clear();
        upstreamDirect.clear();
        // Pre-allocate vectors for every node so even sink/source
        // nodes have an entry (avoids `find()->end()` callers needing
        // to special-case missing keys).
        for (const auto& id : nodeOrder) {
            downstreamDirect[id];
            upstreamDirect[id];
        }
        for (const auto& cid : connectionOrder) {
            auto it = connections.find(cid);
            if (it == connections.end()) continue;
            const auto& c = it->second;
            downstreamDirect[c.fromNodeId].push_back(c.toNodeId);
            upstreamDirect[c.toNodeId].push_back(c.fromNodeId);
        }
    }

    // Build transitive closures via BFS from every node. O(V*(V+E))
    // worst case. Cached until next mutation. For graphs < 10k nodes
    // this is well under a millisecond.
    void EnsureAdjacency() const {
        if (adjacencyCacheValid) return;
        RebuildDirectAdjacency();
        downstreamTransitive.clear();
        upstreamTransitive.clear();
        for (const auto& start : nodeOrder) {
            std::vector<NodeId> downAcc;
            std::vector<NodeId> upAcc;
            std::unordered_set<NodeId> seenDown;
            std::unordered_set<NodeId> seenUp;
            std::queue<NodeId> q;
            // Downstream
            q.push(start);
            seenDown.insert(start);
            while (!q.empty()) {
                NodeId cur = q.front(); q.pop();
                auto it = downstreamDirect.find(cur);
                if (it == downstreamDirect.end()) continue;
                for (const auto& nxt : it->second) {
                    if (seenDown.insert(nxt).second) {
                        downAcc.push_back(nxt);
                        q.push(nxt);
                    }
                }
            }
            // Upstream
            q.push(start);
            seenUp.insert(start);
            while (!q.empty()) {
                NodeId cur = q.front(); q.pop();
                auto it = upstreamDirect.find(cur);
                if (it == upstreamDirect.end()) continue;
                for (const auto& nxt : it->second) {
                    if (seenUp.insert(nxt).second) {
                        upAcc.push_back(nxt);
                        q.push(nxt);
                    }
                }
            }
            downstreamTransitive[start] = std::move(downAcc);
            upstreamTransitive[start]   = std::move(upAcc);
        }
        adjacencyCacheValid = true;
    }

    // Kahn's algorithm topological sort. Sets `topoOrder` and
    // `topoHasCycle`. Empty result + hasCycle=true on cycle.
    void EnsureTopologicalOrder() const {
        if (topoOrderValid) return;
        EnsureAdjacency();
        topoOrder.clear();
        topoHasCycle = false;
        std::unordered_map<NodeId, int> indegree;
        indegree.reserve(nodeOrder.size());
        for (const auto& id : nodeOrder) {
            auto it = upstreamDirect.find(id);
            indegree[id] = it == upstreamDirect.end() ? 0 : static_cast<int>(it->second.size());
        }
        std::queue<NodeId> ready;
        // Use deterministic iteration via nodeOrder
        for (const auto& id : nodeOrder) {
            if (indegree[id] == 0) ready.push(id);
        }
        while (!ready.empty()) {
            NodeId cur = ready.front(); ready.pop();
            topoOrder.push_back(cur);
            auto it = downstreamDirect.find(cur);
            if (it == downstreamDirect.end()) continue;
            for (const auto& nxt : it->second) {
                auto degIt = indegree.find(nxt);
                if (degIt == indegree.end()) continue;
                if (--degIt->second == 0) ready.push(nxt);
            }
        }
        if (topoOrder.size() != nodeOrder.size()) {
            topoHasCycle = true;
            topoOrder.clear();
        }
        topoOrderValid = true;
    }

    // Populate `filterTimeDependentNodes` with every node whose
    // upstream transitive closure contains a time-dependent node.
    // This is a conservative overestimate of the JS-side
    // `filterTimeDependentNodeIds` (which is filter-port-scoped on
    // image nodes) — the refinement waits for `PortDef.isFilterPort`.
    void EnsureFilterTimeDependencies() const {
        if (filterTimeCacheValid) return;
        EnsureAdjacency();
        filterTimeDependentNodes.clear();
        // For each image-type node, check upstream closure for any
        // time-dependent node. Treat node-type matching as "type
        // contains 'Image'" until schemas formally tag node families.
        for (const auto& kv : nodes) {
            const NodeData& n = kv.second;
            // Heuristic: filter-subgraph time-dependency is for
            // image-flavored nodes that pull through a filter port.
            // We err on the side of recomputing for all nodes and
            // let the caller filter — the cost is one set lookup
            // per query, which is what we'd do anyway.
            auto upIt = upstreamTransitive.find(n.id);
            if (upIt == upstreamTransitive.end()) continue;
            bool dependsOnTime = false;
            for (const auto& upId : upIt->second) {
                auto upNode = nodes.find(upId);
                if (upNode == nodes.end()) continue;
                auto schemaIt = schemas.find(upNode->second.type);
                if (schemaIt != schemas.end() && schemaIt->second.isTimeDependent) {
                    dependsOnTime = true;
                    break;
                }
            }
            if (dependsOnTime) {
                filterTimeDependentNodes.insert(n.id);
            }
        }
        filterTimeCacheValid = true;
    }
};

// GraphCore

std::unique_ptr<GraphCore> GraphCore::Create(const GraphId& id) {
    if (id.empty()) return nullptr;
    auto impl = std::make_unique<GraphCoreImpl>();
    impl->id = id;
    return std::unique_ptr<GraphCore>(new GraphCore(std::move(impl)));
}

GraphCore::GraphCore(std::unique_ptr<GraphCoreImpl> impl)
    : _impl(std::move(impl)) {}

GraphCore::~GraphCore() = default;
GraphCore::GraphCore(GraphCore&& other) noexcept = default;
GraphCore& GraphCore::operator=(GraphCore&& other) noexcept = default;

GraphId GraphCore::Id() const {
    return _impl ? _impl->id : "";
}

// Schema

void GraphCore::RegisterNodeType(const NodeTypeSchema& schema) {
    if (!_impl || schema.type.empty()) return;
    _impl->schemas[schema.type] = schema;
    // Time-dependency cache rests on schema state; invalidate.
    _impl->filterTimeCacheValid = false;
}

void GraphCore::UnregisterNodeType(const NodeType& type) {
    if (!_impl) return;
    _impl->schemas.erase(type);
    _impl->filterTimeCacheValid = false;
}

std::optional<NodeTypeSchema> GraphCore::GetNodeTypeSchema(const NodeType& type) const {
    if (!_impl) return std::nullopt;
    auto it = _impl->schemas.find(type);
    if (it == _impl->schemas.end()) return std::nullopt;
    return it->second;
}

// Node mutations

bool GraphCore::AddNode(const NodeData& node) {
    if (!_impl || node.id.empty()) return false;
    if (_impl->nodes.find(node.id) != _impl->nodes.end()) return false;
    _impl->nodes[node.id] = node;
    _impl->nodeOrder.push_back(node.id);
    _impl->connsToNode[node.id];   // ensure entries exist
    _impl->connsFromNode[node.id];
    _impl->InvalidateCaches();
    _impl->FoldContent(GraphCoreImpl::NodeContent(node));
    if (!node.subgraph.empty()) _impl->RepublishLinks();
    GraphChangeEvent ev{};
    ev.kind   = GraphChangeEvent::Kind::NodeAdded;
    ev.nodeId = node.id;
    _impl->Emit(ev);
    return true;
}

bool GraphCore::RemoveNode(const NodeId& id) {
    if (!_impl || id.empty()) return false;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return false;

    // Cascade-remove incident connections WITHOUT emitting per-edge
    // events — the consumer can derive removed edges from the
    // NodeRemoved event. Reduces event traffic for the common case.
    ++_impl->suppressEvents;
    {
        // Copy ids first to avoid invalidating the indices while
        // iterating. ConnsToNode/FromNode are per-endpoint, so a
        // single edge appears in two vectors — collect uniquely.
        std::unordered_set<ConnectionId> incident;
        if (auto toIt = _impl->connsToNode.find(id); toIt != _impl->connsToNode.end()) {
            for (auto& cid : toIt->second) incident.insert(cid);
        }
        if (auto fromIt = _impl->connsFromNode.find(id); fromIt != _impl->connsFromNode.end()) {
            for (auto& cid : fromIt->second) incident.insert(cid);
        }
        for (const auto& cid : incident) {
            Disconnect(cid);
        }
    }
    --_impl->suppressEvents;

    // The Disconnects above folded out the node's connections.
    const uint64_t gone = GraphCoreImpl::NodeContent(it->second);
    const bool wasLinked = !it->second.subgraph.empty();
    _impl->nodes.erase(it);
    SwapPopErase(_impl->nodeOrder, id);
    _impl->connsToNode.erase(id);
    _impl->connsFromNode.erase(id);
    _impl->InvalidateCaches();
    _impl->FoldContent(gone);
    if (wasLinked) _impl->RepublishLinks();

    GraphChangeEvent ev{};
    ev.kind   = GraphChangeEvent::Kind::NodeRemoved;
    ev.nodeId = id;
    _impl->Emit(ev);
    return true;
}

bool GraphCore::MoveNode(const NodeId& id, float x, float y) {
    if (!_impl) return false;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return false;
    if (it->second.x == x && it->second.y == y) return true;  // no-op
    it->second.x = x;
    it->second.y = y;
    GraphChangeEvent ev{};
    ev.kind   = GraphChangeEvent::Kind::NodeMoved;
    ev.nodeId = id;
    _impl->Emit(ev);
    return true;
}

bool GraphCore::ResizeNode(const NodeId& id,
                            std::optional<float> width,
                            std::optional<float> height,
                            std::optional<float> rotation) {
    if (!_impl) return false;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return false;
    // Partial-update semantics (#157): nullopt = "leave alone"; only
    // populated optionals overwrite the stored field. Without this
    // guard a `ResizeNode(id, w, nullopt, nullopt)` would clobber the
    // node's height and rotation back to nullopt — and there's no way
    // to "set width only" from JS where the binding omits the missing
    // args as nullopt by design.
    if (width.has_value())    it->second.width    = width;
    if (height.has_value())   it->second.height   = height;
    if (rotation.has_value()) it->second.rotation = rotation;
    GraphChangeEvent ev{};
    ev.kind   = GraphChangeEvent::Kind::NodeResized;
    ev.nodeId = id;
    _impl->Emit(ev);
    return true;
}

bool GraphCore::SetNodeLabel(const NodeId& id, const std::string& label) {
    if (!_impl) return false;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return false;
    if (it->second.label == label) return true;
    it->second.label = label;
    GraphChangeEvent ev{};
    ev.kind   = GraphChangeEvent::Kind::NodeLabelChanged;
    ev.nodeId = id;
    _impl->Emit(ev);
    return true;
}

bool GraphCore::SetNodeParams(const NodeId& id, const std::string& paramsJson,
                              std::vector<std::string> changedKeys) {
    if (!_impl) return false;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return false;
    if (it->second.paramsJson == paramsJson) return true;
    const uint64_t before = GraphCoreImpl::NodeContent(it->second);
    it->second.paramsJson = paramsJson;
    _impl->FoldContent(before ^ GraphCoreImpl::NodeContent(it->second));
    GraphChangeEvent ev{};
    ev.kind        = GraphChangeEvent::Kind::NodeParamsChanged;
    ev.nodeId      = id;
    ev.changedKeys = std::move(changedKeys);
    _impl->Emit(ev);
    return true;
}

bool GraphCore::SetNodePorts(const NodeId& id, const std::string& portsJson) {
    if (!_impl) return false;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return false;
    if (it->second.portsJson == portsJson) return true;
    const uint64_t before = GraphCoreImpl::NodeContent(it->second);
    it->second.portsJson = portsJson;
    _impl->FoldContent(before ^ GraphCoreImpl::NodeContent(it->second));
    // Ports can change which input/output a connection targets; flush
    // adjacency caches since validation may change.
    _impl->filterTimeCacheValid = false;
    GraphChangeEvent ev{};
    ev.kind   = GraphChangeEvent::Kind::NodeParamsChanged;  // same UI invalidation domain
    ev.nodeId = id;
    _impl->Emit(ev);
    return true;
}

bool GraphCore::SetNodeFlags(const NodeId& id, bool hidden, bool minimal, bool exported) {
    if (!_impl) return false;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return false;
    if (it->second.hidden == hidden && it->second.minimal == minimal && it->second.exported == exported) return true;
    const uint64_t before = GraphCoreImpl::NodeContent(it->second);
    it->second.hidden   = hidden;
    it->second.minimal  = minimal;
    it->second.exported = exported;
    _impl->FoldContent(before ^ GraphCoreImpl::NodeContent(it->second));
    GraphChangeEvent ev{};
    ev.kind   = GraphChangeEvent::Kind::NodeFlagsChanged;
    ev.nodeId = id;
    _impl->Emit(ev);
    return true;
}

bool GraphCore::SetNodeManagedBy(const NodeId& id, const std::string& managedBy) {
    if (!_impl) return false;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return false;
    if (it->second.managedBy == managedBy) return true;
    it->second.managedBy = managedBy;
    GraphChangeEvent ev{};
    ev.kind   = GraphChangeEvent::Kind::NodeFlagsChanged;
    ev.nodeId = id;
    _impl->Emit(ev);
    return true;
}

bool GraphCore::SetGraph(const std::vector<NodeData>& newNodes,
                          const std::vector<ConnectionData>& newConnections,
                          bool keepView) {
    if (!_impl) return false;
    // Validate first: no duplicate ids in newNodes/newConnections, no
    // dangling connection endpoints. On failure, the existing state
    // is untouched. Each reject states its reason on stderr: the caller
    // only sees `false`, and a silent atomic reject leaves the shadow
    // stale vs. React state.
    std::unordered_set<NodeId> nodeIdSet;
    nodeIdSet.reserve(newNodes.size());
    for (const auto& n : newNodes) {
        if (n.id.empty()) {
            fprintf(stderr, "[GraphCore] SetGraph rejected: empty node id (type '%s')\n", n.type.c_str());
            return false;
        }
        if (!nodeIdSet.insert(n.id).second) {
            fprintf(stderr, "[GraphCore] SetGraph rejected: duplicate node id '%s' (type '%s')\n", n.id.c_str(), n.type.c_str());
            return false;
        }
    }
    std::unordered_set<ConnectionId> connIdSet;
    connIdSet.reserve(newConnections.size());
    for (const auto& c : newConnections) {
        if (c.id.empty()) {
            fprintf(stderr, "[GraphCore] SetGraph rejected: empty connection id (%s -> %s)\n", c.fromNodeId.c_str(), c.toNodeId.c_str());
            return false;
        }
        if (!connIdSet.insert(c.id).second) {
            fprintf(stderr, "[GraphCore] SetGraph rejected: duplicate connection id '%s'\n", c.id.c_str());
            return false;
        }
        if (nodeIdSet.find(c.fromNodeId) == nodeIdSet.end()) {
            fprintf(stderr, "[GraphCore] SetGraph rejected: connection '%s' from missing node '%s'\n", c.id.c_str(), c.fromNodeId.c_str());
            return false;
        }
        if (nodeIdSet.find(c.toNodeId) == nodeIdSet.end()) {
            fprintf(stderr, "[GraphCore] SetGraph rejected: connection '%s' to missing node '%s'\n", c.id.c_str(), c.toNodeId.c_str());
            return false;
        }
    }

    // Atomic replace. Suppress per-event emissions; emit one BulkChange.
    // Kept view fields are read before the clear.
    std::unordered_map<NodeId, NodeData> kept;
    if (keepView) {
        for (const auto& n : newNodes) {
            auto it = _impl->nodes.find(n.id);
            if (it == _impl->nodes.end()) continue;
            NodeData merged = n;
            merged.x = it->second.x;
            merged.y = it->second.y;
            merged.width = it->second.width;
            merged.height = it->second.height;
            merged.rotation = it->second.rotation;
            merged.label = it->second.label;
            merged.hidden = it->second.hidden;
            merged.minimal = it->second.minimal;
            kept.emplace(n.id, std::move(merged));
        }
    }
    ++_impl->suppressEvents;
    _impl->nodes.clear();
    _impl->connections.clear();
    _impl->nodeOrder.clear();
    _impl->connectionOrder.clear();
    _impl->connsToNode.clear();
    _impl->connsFromNode.clear();
    for (const auto& n : newNodes) {
        auto k = kept.find(n.id);
        _impl->nodes[n.id] = k != kept.end() ? std::move(k->second) : n;
        _impl->nodeOrder.push_back(n.id);
        _impl->connsToNode[n.id];
        _impl->connsFromNode[n.id];
    }
    for (const auto& c : newConnections) {
        _impl->connections[c.id] = c;
        _impl->connectionOrder.push_back(c.id);
        _impl->connsToNode[c.toNodeId].push_back(c.id);
        _impl->connsFromNode[c.fromNodeId].push_back(c.id);
    }
    _impl->InvalidateCaches();
    _impl->RepublishContent();
    --_impl->suppressEvents;

    GraphChangeEvent ev{};
    ev.kind = GraphChangeEvent::Kind::BulkChange;
    _impl->Emit(ev);
    return true;
}

// Connection mutations

ConnectResult GraphCore::Connect(const ConnectionData& conn) {
    ConnectResult res{};
    if (!_impl || conn.id.empty()) { res.reason = "invalid id"; return res; }
    if (_impl->connections.find(conn.id) != _impl->connections.end()) {
        res.reason = "duplicate connection id";
        return res;
    }
    if (_impl->nodes.find(conn.fromNodeId) == _impl->nodes.end()) {
        res.reason = "fromNodeId not found";
        return res;
    }
    if (_impl->nodes.find(conn.toNodeId) == _impl->nodes.end()) {
        res.reason = "toNodeId not found";
        return res;
    }
    if (conn.fromNodeId == conn.toNodeId) {
        res.reason = "self-connection";
        return res;
    }
    // Input ports take one connection. Find any existing inbound
    // connection on the target port and remove it atomically.
    ConnectionId existingInbound;
    {
        auto& vec = _impl->connsToNode[conn.toNodeId];
        for (const auto& cid : vec) {
            auto it = _impl->connections.find(cid);
            if (it != _impl->connections.end() && it->second.toPortId == conn.toPortId) {
                existingInbound = cid;
                break;
            }
        }
    }
    // Cycle check on the prospective edge.
    if (WouldCreateCycle(conn.fromNodeId, conn.toNodeId)) {
        res.reason = "would create cycle";
        return res;
    }

    // Apply: remove displaced inbound (if any), then insert new.
    ++_impl->suppressEvents;
    if (!existingInbound.empty()) {
        Disconnect(existingInbound);
    }
    _impl->connections[conn.id] = conn;
    _impl->connectionOrder.push_back(conn.id);
    _impl->connsToNode[conn.toNodeId].push_back(conn.id);
    _impl->connsFromNode[conn.fromNodeId].push_back(conn.id);
    _impl->InvalidateCaches();
    _impl->FoldContent(GraphCoreImpl::ConnContent(conn));
    --_impl->suppressEvents;

    GraphChangeEvent ev{};
    ev.kind         = GraphChangeEvent::Kind::ConnectionAdded;
    ev.connectionId = conn.id;
    ev.fromNodeId   = conn.fromNodeId;
    ev.toNodeId     = conn.toNodeId;
    _impl->Emit(ev);

    res.success              = true;
    res.replacedConnectionId = existingInbound;
    return res;
}

bool GraphCore::Disconnect(const ConnectionId& id) {
    if (!_impl || id.empty()) return false;
    auto it = _impl->connections.find(id);
    if (it == _impl->connections.end()) return false;
    const NodeId fromNode = it->second.fromNodeId;
    const NodeId toNode   = it->second.toNodeId;
    if (auto toIt = _impl->connsToNode.find(toNode); toIt != _impl->connsToNode.end()) {
        SwapPopErase(toIt->second, id);
    }
    if (auto fromIt = _impl->connsFromNode.find(fromNode); fromIt != _impl->connsFromNode.end()) {
        SwapPopErase(fromIt->second, id);
    }
    SwapPopErase(_impl->connectionOrder, id);
    const uint64_t gone = GraphCoreImpl::ConnContent(it->second);
    _impl->connections.erase(it);
    _impl->InvalidateCaches();
    _impl->FoldContent(gone);

    GraphChangeEvent ev{};
    ev.kind         = GraphChangeEvent::Kind::ConnectionRemoved;
    ev.connectionId = id;
    ev.fromNodeId   = fromNode;
    ev.toNodeId     = toNode;
    _impl->Emit(ev);
    return true;
}

ConnectResult GraphCore::ReplaceConnection(const ConnectionId& oldId,
                                            const ConnectionData& newConn) {
    ConnectResult res{};
    if (!_impl) { res.reason = "no impl"; return res; }
    // Pre-validate: target endpoints exist, new id is unique (unless
    // it equals oldId), no cycle, no self-connection.
    if (newConn.id.empty()) { res.reason = "invalid id"; return res; }
    if (_impl->nodes.find(newConn.fromNodeId) == _impl->nodes.end()) {
        res.reason = "fromNodeId not found"; return res;
    }
    if (_impl->nodes.find(newConn.toNodeId) == _impl->nodes.end()) {
        res.reason = "toNodeId not found"; return res;
    }
    if (newConn.fromNodeId == newConn.toNodeId) {
        res.reason = "self-connection"; return res;
    }
    if (newConn.id != oldId && _impl->connections.find(newConn.id) != _impl->connections.end()) {
        res.reason = "duplicate connection id"; return res;
    }

    // For cycle check, simulate by removing the old edge first (since
    // it may itself be the only edge connecting from→to and the new
    // edge re-creates it under a different id). Stash the old data
    // first so we can re-insert it verbatim if the cycle check fails
    // — the API promises atomic replace, so a failed call must leave
    // the graph in its pre-call state.
    std::optional<ConnectionData> oldStash;
    if (auto it = _impl->connections.find(oldId); it != _impl->connections.end()) {
        oldStash = it->second;
    }

    // Suppress events while we swap; emit one ConnectionAdded at the
    // end. (Consumers can re-snapshot if they need finer detail.)
    ++_impl->suppressEvents;
    if (oldStash) Disconnect(oldId);
    if (WouldCreateCycle(newConn.fromNodeId, newConn.toNodeId)) {
        // Rollback: re-insert the stashed old connection. By
        // construction the old edge was valid and its endpoints
        // still exist (we validated above), so the insert can't fail.
        if (oldStash) {
            _impl->connections[oldStash->id] = *oldStash;
            _impl->connectionOrder.push_back(oldStash->id);
            _impl->connsToNode[oldStash->toNodeId].push_back(oldStash->id);
            _impl->connsFromNode[oldStash->fromNodeId].push_back(oldStash->id);
            _impl->InvalidateCaches();
            _impl->FoldContent(GraphCoreImpl::ConnContent(*oldStash));
        }
        --_impl->suppressEvents;
        res.reason = "would create cycle";
        return res;
    }
    // Insert new connection.
    _impl->connections[newConn.id] = newConn;
    _impl->connectionOrder.push_back(newConn.id);
    _impl->connsToNode[newConn.toNodeId].push_back(newConn.id);
    _impl->connsFromNode[newConn.fromNodeId].push_back(newConn.id);
    _impl->InvalidateCaches();
    _impl->FoldContent(GraphCoreImpl::ConnContent(newConn));
    --_impl->suppressEvents;

    GraphChangeEvent ev{};
    ev.kind         = GraphChangeEvent::Kind::ConnectionAdded;
    ev.connectionId = newConn.id;
    ev.fromNodeId   = newConn.fromNodeId;
    ev.toNodeId     = newConn.toNodeId;
    _impl->Emit(ev);

    res.success = true;
    return res;
}

// Queries

uint64_t GraphCore::TopologyGeneration() const { return _impl->topologyGeneration; }

uint64_t GraphCore::ContentHash() const {
    return _impl ? _impl->contentHash.load(std::memory_order_acquire) : 0;
}

std::shared_ptr<const std::vector<GraphId>> GraphCore::LinkedSubgraphs() const {
    if (!_impl) return std::make_shared<const std::vector<GraphId>>();
    std::lock_guard<std::mutex> lock(_impl->linksMu);
    return _impl->linkedSubgraphs;
}

std::optional<NodeData> GraphCore::GetNode(const NodeId& id) const {
    if (!_impl) return std::nullopt;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return std::nullopt;
    return it->second;
}

bool GraphCore::GetNodeLabel(const NodeId& id, std::string& label, std::string& type) const {
    if (!_impl) return false;
    auto it = _impl->nodes.find(id);
    if (it == _impl->nodes.end()) return false;
    label = it->second.label;
    type = it->second.type;
    return true;
}

std::optional<ConnectionData> GraphCore::GetConnection(const ConnectionId& id) const {
    if (!_impl) return std::nullopt;
    auto it = _impl->connections.find(id);
    if (it == _impl->connections.end()) return std::nullopt;
    return it->second;
}

std::vector<NodeId> GraphCore::ListNodeIds() const {
    if (!_impl) return {};
    return _impl->nodeOrder;
}

void GraphCore::ForEachNode(const std::function<void(const NodeData&, uint64_t content)>& fn) const {
    if (!_impl) return;
    const auto& ordered = _impl->NodesInOrder();
    const bool kept = _impl->contentByOrder.size() == ordered.size();
    for (size_t i = 0; i < ordered.size(); ++i) {
        const NodeData* n = ordered[i];
        if (!n) continue;
        fn(*n, kept ? _impl->contentByOrder[i] : GraphCoreImpl::NodeContent(*n));
    }
}

void GraphCore::ForEachConnection(const std::function<void(const ConnectionData&)>& fn) const {
    if (!_impl) return;
    for (const ConnectionData* c : _impl->ConnectionsInOrder()) {
        if (c) fn(*c);
    }
}

std::vector<ConnectionId> GraphCore::ListConnectionIds() const {
    if (!_impl) return {};
    return _impl->connectionOrder;
}

size_t GraphCore::NodeCount() const {
    return _impl ? _impl->nodes.size() : 0;
}

size_t GraphCore::ConnectionCount() const {
    return _impl ? _impl->connections.size() : 0;
}

bool GraphCore::HasNode(const NodeId& id) const {
    return _impl && _impl->nodes.find(id) != _impl->nodes.end();
}

bool GraphCore::HasConnection(const ConnectionId& id) const {
    return _impl && _impl->connections.find(id) != _impl->connections.end();
}

std::vector<ConnectionId> GraphCore::ConnectionsToNode(const NodeId& id) const {
    if (!_impl) return {};
    auto it = _impl->connsToNode.find(id);
    if (it == _impl->connsToNode.end()) return {};
    return it->second;
}

std::vector<ConnectionId> GraphCore::ConnectionsFromNode(const NodeId& id) const {
    if (!_impl) return {};
    auto it = _impl->connsFromNode.find(id);
    if (it == _impl->connsFromNode.end()) return {};
    return it->second;
}

std::vector<ConnectionId> GraphCore::ConnectionsToPort(const NodeId& nodeId, const PortId& portId) const {
    if (!_impl) return {};
    std::vector<ConnectionId> out;
    auto it = _impl->connsToNode.find(nodeId);
    if (it == _impl->connsToNode.end()) return out;
    for (const auto& cid : it->second) {
        auto cIt = _impl->connections.find(cid);
        if (cIt != _impl->connections.end() && cIt->second.toPortId == portId) {
            out.push_back(cid);
        }
    }
    return out;
}

std::vector<ConnectionId> GraphCore::ConnectionsFromPort(const NodeId& nodeId, const PortId& portId) const {
    if (!_impl) return {};
    std::vector<ConnectionId> out;
    auto it = _impl->connsFromNode.find(nodeId);
    if (it == _impl->connsFromNode.end()) return out;
    for (const auto& cid : it->second) {
        auto cIt = _impl->connections.find(cid);
        if (cIt != _impl->connections.end() && cIt->second.fromPortId == portId) {
            out.push_back(cid);
        }
    }
    return out;
}

// Topology queries (G2)

std::vector<NodeId> GraphCore::DownstreamNodes(const NodeId& id, bool transitive) const {
    if (!_impl || !HasNode(id)) return {};
    _impl->EnsureAdjacency();
    const auto& src = transitive ? _impl->downstreamTransitive : _impl->downstreamDirect;
    auto it = src.find(id);
    if (it == src.end()) return {};
    return it->second;
}

std::vector<NodeId> GraphCore::UpstreamNodes(const NodeId& id, bool transitive) const {
    if (!_impl || !HasNode(id)) return {};
    _impl->EnsureAdjacency();
    const auto& src = transitive ? _impl->upstreamTransitive : _impl->upstreamDirect;
    auto it = src.find(id);
    if (it == src.end()) return {};
    return it->second;
}

std::vector<NodeId> GraphCore::TopologicalOrder() const {
    if (!_impl) return {};
    _impl->EnsureTopologicalOrder();
    return _impl->topoOrder;
}

bool GraphCore::IsTimeNode(const NodeId& nodeId) const {
    if (!_impl) return false;
    auto nIt = _impl->nodes.find(nodeId);
    if (nIt == _impl->nodes.end()) return false;
    auto sIt = _impl->schemas.find(nIt->second.type);
    return sIt != _impl->schemas.end() && sIt->second.isTimeDependent;
}

bool GraphCore::HasUpstreamTimeDependent(const NodeId& nodeId) const {
    if (!_impl) return false;
    _impl->EnsureFilterTimeDependencies();
    return _impl->filterTimeDependentNodes.find(nodeId)
        != _impl->filterTimeDependentNodes.end();
}

// Validation (G3)
//
// Port-type compatibility mirrors `COMPATIBLE_TYPES` in
// `js/src/graph-model/validation.ts`. Numeric family
// (number, vector2/3/4, color) is fully interconvertible; image / video /
// text / renderer2d / material / signal / mesh / skeleton isolate to
// themselves (a Character or an Effect node's effect also goes into a
// Scene's mesh input, by the node's `takesCharacter`, in CanConnect); `any` is universal. `signal` isolating is what refuses a channel dropped on an
// `in-param-*` port (those are declared `number`): the merge seam below has
// no clock to sample the channel at. See docs/signal-design.md.

bool GraphCore::ArePortTypesCompatible(PortType source, PortType target) const {
    // Exact match always allowed.
    if (source == target) return true;
    // `any` is universal in both directions.
    if (source == PortType::Any || target == PortType::Any) return true;

    auto isNumeric = [](PortType t) {
        switch (t) {
            case PortType::Number:
            case PortType::Vector2:
            case PortType::Vector3:
            case PortType::Vector4:
            case PortType::Color:
                return true;
            default:
                return false;
        }
    };
    // Numeric family is fully interconvertible.
    if (isNumeric(source) && isNumeric(target)) return true;
    // Otherwise isolated.
    return false;
}

bool GraphCore::NeedsCoercion(PortType source, PortType target) const {
    if (source == target) return false;
    if (source == PortType::Any || target == PortType::Any) return false;
    return ArePortTypesCompatible(source, target);
}

namespace {

// Resolve a port's type for a given node + portId, consulting the
// schema first and falling back to "Any" if no schema entry exists
// (dynamic-port nodes). Direction is `true` for output ports.
PortType ResolvePortType(const std::unordered_map<NodeType, NodeTypeSchema>& schemas,
                         const NodeData& node, const PortId& portId, bool isOutput) {
    auto sIt = schemas.find(node.type);
    if (sIt != schemas.end()) {
        // Schemas register the DEFINITION port ids ("out-video"), but live
        // instances carry node-prefixed ids ("<nodeId>-out-video") — the
        // dual-form rule from the JS side.
        // Matching only the exact id silently fell
        // back to Any for every prefixed lookup, turning the whole native
        // type check into a wildcard (field bug: a `video` output connected
        // to an `imageArray` input). Strip the instance prefix and accept
        // either form.
        PortId local = portId;
        const std::string prefix = node.id + "-";
        if (local.size() > prefix.size() && local.compare(0, prefix.size(), prefix) == 0) {
            local = local.substr(prefix.size());
        }
        const auto& ports = isOutput ? sIt->second.outputs : sIt->second.inputs;
        for (const auto& p : ports) {
            if (p.id == portId || p.id == local) return p.type;
        }
    }
    // Without a schema entry, allow the connection — JS-side
    // validation may have richer rules for dynamic-port nodes (Plot,
    // subgraphs). The native check is conservative: it rejects only
    // confirmed incompatibilities.
    return PortType::Any;
}

}  // namespace

CanConnectResult GraphCore::CanConnect(const NodeId& fromNodeId, const PortId& fromPortId,
                                        const NodeId& toNodeId,   const PortId& toPortId) const {
    CanConnectResult res{};
    if (!_impl) { res.reason = "no impl"; return res; }
    if (fromNodeId == toNodeId) { res.reason = "self-connection"; return res; }
    auto fromIt = _impl->nodes.find(fromNodeId);
    auto toIt   = _impl->nodes.find(toNodeId);
    if (fromIt == _impl->nodes.end()) { res.reason = "fromNodeId not found"; return res; }
    if (toIt   == _impl->nodes.end()) { res.reason = "toNodeId not found";   return res; }

    // #1060: a node whose schema says `followsInput` takes a video on an
    // image input, and its image outputs carry one while any image input is
    // fed a video. So the wire is checked with itself in and the wire it
    // replaces out, and so is every wire a type flip reaches downstream. A
    // port native can't type (a dynamic-port node) reads as Any, so this
    // stays a superset of the JS check (graph-model/resolvedPortTypes.ts).
    const auto& schemas = _impl->schemas;
    auto follows = [&](const NodeData& n) {
        auto it = schemas.find(n.type);
        return it != schemas.end() && it->second.followsInput;
    };
    // Port review B5: a Skeleton's Character goes into a mesh input only on
    // a node whose schema says `takesCharacter` (a Scene's object), as the
    // JS rule does (portTakesType). A mesh never becomes a Character.
    auto takesCharacter = [&](const NodeData& n) {
        auto it = schemas.find(n.type);
        return it != schemas.end() && it->second.takesCharacter;
    };
    auto samePort = [](const NodeId& nodeId, const PortId& a, const PortId& b) {
        const std::string prefix = nodeId + "-";
        auto local = [&](const PortId& p) {
            return p.size() > prefix.size() && p.compare(0, prefix.size(), prefix) == 0 ? p.substr(prefix.size()) : p;
        };
        return local(a) == local(b);
    };
    // What a follower's image ports carry: Image (not fed), Video, or Any
    // (fed by a port native can't type). `withWire`: the new wire counts.
    std::unordered_map<NodeId, PortType> fedBefore, fedAfter;
    std::function<PortType(const NodeId&, const PortId&, bool)> outType;
    std::function<PortType(const NodeId&, bool)> fedType = [&](const NodeId& id, bool withWire) -> PortType {
        auto& memo = withWire ? fedAfter : fedBefore;
        if (auto m = memo.find(id); m != memo.end()) return m->second;
        memo[id] = PortType::Image;   // a cycle (refused below) reads as not fed
        PortType result = PortType::Image;
        auto nIt = _impl->nodes.find(id);
        if (nIt != _impl->nodes.end() && follows(nIt->second)) {
            auto feed = [&](const NodeId& srcId, const PortId& srcPort, const PortId& dstPort) {
                if (ResolvePortType(schemas, nIt->second, dstPort, /*isOutput*/false) != PortType::Image) return;
                const PortType t = outType(srcId, srcPort, withWire);
                if (t == PortType::Video) result = PortType::Video;
                else if (t == PortType::Any && result != PortType::Video) result = PortType::Any;
            };
            if (auto cIt = _impl->connsToNode.find(id); cIt != _impl->connsToNode.end()) {
                for (const auto& cid : cIt->second) {
                    auto conn = _impl->connections.find(cid);
                    if (conn == _impl->connections.end()) continue;
                    const ConnectionData& c = conn->second;
                    if (withWire && id == toNodeId && samePort(id, c.toPortId, toPortId)) continue;   // replaced
                    feed(c.fromNodeId, c.fromPortId, c.toPortId);
                }
            }
            if (withWire && id == toNodeId) feed(fromNodeId, fromPortId, toPortId);
        }
        memo[id] = result;
        return result;
    };
    outType = [&](const NodeId& id, const PortId& portId, bool withWire) -> PortType {
        auto nIt = _impl->nodes.find(id);
        if (nIt == _impl->nodes.end()) return PortType::Any;
        const PortType declared = ResolvePortType(schemas, nIt->second, portId, /*isOutput*/true);
        if (declared != PortType::Image || !follows(nIt->second)) return declared;
        return fedType(id, withWire);
    };
    auto takes = [&](PortType source, PortType target, const NodeData& to) {
        return ArePortTypesCompatible(source, target)
            || (target == PortType::Image && source == PortType::Video && follows(to))
            || (target == PortType::Mesh && (source == PortType::Skeleton || source == PortType::Effect) && takesCharacter(to));
    };

    PortType srcType = outType(fromNodeId, fromPortId, /*withWire*/false);
    PortType dstType = ResolvePortType(schemas, toIt->second, toPortId, /*isOutput*/false);
    if (!takes(srcType, dstType, toIt->second)) {
        res.reason = "incompatible port types";
        return res;
    }
    res.needsCoercion = NeedsCoercion(srcType, dstType);

    if (WouldCreateCycle(fromNodeId, toNodeId)) {
        res.reason = "would create cycle";
        return res;
    }

    // A follower the wire flips: every wire out of it must still type-check.
    if (follows(toIt->second) && fedType(toNodeId, false) != fedType(toNodeId, true)) {
        std::vector<NodeId> flipped{toNodeId};
        std::unordered_set<NodeId> seen{toNodeId};
        while (!flipped.empty()) {
            const NodeId id = flipped.back();
            flipped.pop_back();
            auto fIt = _impl->connsFromNode.find(id);
            if (fIt == _impl->connsFromNode.end()) continue;
            for (const auto& cid : fIt->second) {
                auto conn = _impl->connections.find(cid);
                if (conn == _impl->connections.end()) continue;
                const ConnectionData& c = conn->second;
                if (c.toNodeId == toNodeId && samePort(toNodeId, c.toPortId, toPortId)) continue;   // replaced
                auto dIt = _impl->nodes.find(c.toNodeId);
                if (dIt == _impl->nodes.end()) continue;
                const PortType s = outType(id, c.fromPortId, true);
                const PortType t = ResolvePortType(schemas, dIt->second, c.toPortId, /*isOutput*/false);
                if (!takes(s, t, dIt->second)) {
                    res.reason = "incompatible port types downstream";
                    return res;
                }
                if (follows(dIt->second) && seen.insert(c.toNodeId).second
                    && fedType(c.toNodeId, false) != fedType(c.toNodeId, true)) {
                    flipped.push_back(c.toNodeId);
                }
            }
        }
    }

    // Identify any existing inbound connection on the target port.
    // `find` (not `operator[]`) — the method is const and we MUST NOT
    // silently insert a default-constructed entry for a missing key.
    // (Today every reached `toNodeId` has an entry seeded by AddNode,
    // but a future caller hitting this code path with an unknown id
    // would mutate state via the const path otherwise.)
    if (auto it = _impl->connsToNode.find(toNodeId); it != _impl->connsToNode.end()) {
        for (const auto& cid : it->second) {
            auto cIt = _impl->connections.find(cid);
            if (cIt != _impl->connections.end() && cIt->second.toPortId == toPortId) {
                res.replacesConnectionId = cid;
                break;
            }
        }
    }

    res.ok = true;
    return res;
}

bool GraphCore::WouldCreateCycle(const NodeId& fromNodeId, const NodeId& toNodeId) const {
    if (!_impl) return false;
    if (fromNodeId == toNodeId) return true;
    // Walk downstream from `toNodeId` and see if we reach `fromNodeId`.
    // If yes, adding fromNodeId→toNodeId would close a cycle.
    _impl->EnsureAdjacency();
    auto it = _impl->downstreamTransitive.find(toNodeId);
    if (it == _impl->downstreamTransitive.end()) return false;
    for (const auto& n : it->second) {
        if (n == fromNodeId) return true;
    }
    return false;
}

// Subscription (G4)

void GraphCore::SetChangeCallback(ChangeCallback cb) {
    if (!_impl) return;
    _impl->changeCallback = std::move(cb);
}

void GraphCore::ClearChangeCallback() {
    if (!_impl) return;
    _impl->changeCallback = nullptr;
}

// Snapshots

std::vector<NodeData> GraphCore::SnapshotNodes() const {
    if (!_impl) return {};
    std::vector<NodeData> out;
    out.reserve(_impl->nodeOrder.size());
    for (const NodeData* n : _impl->NodesInOrder()) {
        if (n) out.push_back(*n);
    }
    return out;
}

std::vector<ConnectionData> GraphCore::SnapshotConnections() const {
    if (!_impl) return {};
    std::vector<ConnectionData> out;
    out.reserve(_impl->connectionOrder.size());
    for (const ConnectionData* c : _impl->ConnectionsInOrder()) {
        if (c) out.push_back(*c);
    }
    return out;
}

GraphPipelineSnapshot GraphCore::Snapshot() const {
    GraphPipelineSnapshot snap;
    if (!_impl) return snap;
    snap.topologyGeneration = _impl->topologyGeneration;
    snap.topoOrder = TopologicalOrder();
    snap.nodes.reserve(_impl->nodes.size());
    for (const auto& kv : _impl->nodes) {
        snap.nodes.emplace(kv.first, kv.second);
    }
    snap.inboundByNode.reserve(_impl->connsToNode.size());
    for (const auto& kv : _impl->connsToNode) {
        auto& resolved = snap.inboundByNode[kv.first];
        resolved.reserve(kv.second.size());
        for (const auto& cid : kv.second) {
            auto cIt = _impl->connections.find(cid);
            if (cIt != _impl->connections.end()) resolved.push_back(cIt->second);
        }
    }
    return snap;
}

// GraphRegistry

struct GraphRegistry::Impl {
    std::unordered_map<GraphId, std::unique_ptr<GraphCore>> graphs;
    uint64_t nextGraphSeq = 1;
    // Shared with each graph, so SetObserver reaches graphs made before it.
    std::shared_ptr<GraphRegistry::Observer> observer = std::make_shared<GraphRegistry::Observer>();
};

GraphRegistry::GraphRegistry()
    : _impl(std::make_unique<Impl>()) {}

GraphRegistry::~GraphRegistry() = default;

GraphCore* GraphRegistry::Create() {
    if (!_impl) return nullptr;
    GraphId id = "graph-" + std::to_string(_impl->nextGraphSeq++);
    auto graph = GraphCore::Create(id);
    if (!graph) return nullptr;
    GraphCore* raw = graph.get();
    if (raw->_impl) raw->_impl->observer = _impl->observer;
    _impl->graphs[id] = std::move(graph);
    return raw;
}

GraphCore* GraphRegistry::Register(std::unique_ptr<GraphCore> graph) {
    if (!_impl || !graph) return nullptr;
    GraphId id = graph->Id();
    if (id.empty()) return nullptr;
    if (_impl->graphs.find(id) != _impl->graphs.end()) return nullptr;
    GraphCore* raw = graph.get();
    if (raw->_impl) raw->_impl->observer = _impl->observer;
    _impl->graphs[id] = std::move(graph);
    return raw;
}

GraphCore* GraphRegistry::Get(const GraphId& id) {
    if (!_impl) return nullptr;
    auto it = _impl->graphs.find(id);
    return it == _impl->graphs.end() ? nullptr : it->second.get();
}

const GraphCore* GraphRegistry::Get(const GraphId& id) const {
    if (!_impl) return nullptr;
    auto it = _impl->graphs.find(id);
    return it == _impl->graphs.end() ? nullptr : it->second.get();
}

bool GraphRegistry::Release(const GraphId& id) {
    if (!_impl) return false;
    auto it = _impl->graphs.find(id);
    if (it == _impl->graphs.end()) return false;
    _impl->graphs.erase(it);
    return true;
}

void GraphRegistry::ForEach(const std::function<void(GraphCore&)>& fn) {
    if (!_impl || !fn) return;
    for (auto& kv : _impl->graphs) {
        if (kv.second) fn(*kv.second);
    }
}

size_t GraphRegistry::Size() const {
    return _impl ? _impl->graphs.size() : 0;
}

void GraphRegistry::SetObserver(Observer observer) {
    if (_impl) *_impl->observer = std::move(observer);
}

}  // namespace magerie
