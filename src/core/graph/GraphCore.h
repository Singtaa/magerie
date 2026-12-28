#pragma once

// GraphCore: the native node-graph topology model.
//
// Storage, derived indices, validation and subscriptions, behind
// `magerie.graph.*` and reached from JS through `getRootGraphHandle()`
// (`js/src/graph-model/nativeShadow.ts`). A parallel storage authority:
// every JS-side commit pushes into this native shadow synchronously,
// and the React render path reads JS state (the render-authority flip
// is deferred, G5b in `src/core/graph/README.md`).
//
// One GraphCore per document (and per top-level subgraph instance).
// Owns: node + connection storage, derived indices (connections-by-
// target/source, transitive adjacency, time-node set, filter-subgraph
// time dependency), validation rules, change subscriptions. The
// canonical source of truth for graph topology.
//
// Threading: main thread only, like the canvas model: the dispatcher
// (#141 P4) and the UI run there, and the mutation rate is bounded by
// gesture / keyboard input. No worker-thread access.
//
// Ownership: `GraphRegistry` (owned by App) holds the
// `std::unique_ptr`. JS receives an opaque handle (`std::string`)
// and never owns the underlying object directly. Handles survive JS
// hot reload: the registry outlives the QuickJS VM. Schema (port
// types, default params, node-type metadata) stays in JS and is
// pushed into the GraphCore's validation table at register time via
// `RegisterNodeType`.
//
// Boundary: params are opaque JSON strings on this side; GraphCore
// never inspects them. The JS binding stringifies on write and parses
// on read, so graph storage is independent of the QuickJS runtime (no
// JSValue in this header) and the .mage serializer is a straight
// passthrough. A native executor that needs typed params adds an
// accessor per node type (#141 P4+).

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

class GraphCoreImpl;

// Identifier types. Strings to match the existing JS-side node-id /
// connection-id format (UUIDs generated client-side). Native does not
// generate ids — callers (JS) provide them, native rejects duplicates.
using GraphId      = std::string;
using NodeId       = std::string;
using ConnectionId = std::string;
using PortId       = std::string;       // local-to-node port id
using NodeType     = std::string;

// Mirror of the JS `PortType` union in `js/src/graph-model/types.ts`.
// Stored as an enum natively for fast compatibility checks. The
// string ↔ enum conversion lives in the binding layer.
enum class PortType : uint8_t {
    Any = 0,
    Image,
    Number,
    Vector2,
    Vector3,
    Vector4,
    Color,
    Text,
    Video,
    Renderer2D,
    Material,
    ImageArray,
    Signal,
    Mesh,
    Skeleton,
    Effect,
    Path,
    Table,
};

// Port shape used by the validation table. Mirrors `Port` in
// `js/src/graph-model/types.ts` minus UI fields (name, visibleWhen)
// which the topology layer doesn't need. `alignWithParam` is kept
// because it affects which connections are valid on subgraph
// input/output proxy nodes (the JS GraphInput/GraphOutput pattern).
struct PortDef {
    PortId   id;
    PortType type = PortType::Any;
    // For subgraph proxy nodes: the param key whose value drives the
    // port's runtime type. Empty for static-typed ports.
    std::string alignWithParam;
};

// Per-node-type validation entry. Registered by JS at startup via
// `RegisterNodeType`. The native validation path looks up by node
// type rather than re-resolving the JS-side node-type registry on
// every CanConnect call.
struct NodeTypeSchema {
    NodeType type;
    std::vector<PortDef> inputs;
    std::vector<PortDef> outputs;
    // True if this node type's output depends on time (time / wave /
    // playback nodes). The pipeline's playback dirty-walk uses this
    // to mark time nodes dirty per tick.
    bool isTimeDependent = false;
    // #1060: its image ports also take a video, and carry one while any
    // image input is fed a video (an image filter on footage). CanConnect
    // resolves it with the wire in.
    bool followsInput = false;
    // Port review B5: its mesh inputs also take a Skeleton's Character
    // (Scene's objects, and only those). CanConnect reads it.
    bool takesCharacter = false;
    // What a person calls it ("Color Palette"), for a message about the node.
    std::string displayName;
};

// All node fields. Persisted 1:1 to .mage. Mirrors `GraphNode` in
// `js/src/graph-model/types.ts`; `paramsJson` and `portsJson` are
// opaque blobs from this layer's perspective.
struct NodeData {
    NodeId      id;
    NodeType    type;
    float       x = 0;
    float       y = 0;
    // Optional fields — empty string / nullopt encodes "absent".
    std::string label;
    std::optional<float> width;
    std::optional<float> height;
    std::optional<float> rotation;
    // JSON-serialized params object. Native does not inspect.
    std::string paramsJson = "{}";
    // JSON-serialized per-instance port snapshots (the JS-side
    // GraphNode.inputs / GraphNode.outputs arrays). When the schema
    // for this node type is registered via `RegisterNodeType`,
    // validation prefers the schema; this blob is the .mage round-
    // trip carrier and the per-instance overrides for dynamic-port
    // nodes (where ports vary by params).
    std::string portsJson = "{\"inputs\":[],\"outputs\":[]}";
    bool        hidden    = false;
    bool        minimal   = false;
    bool        exported  = false;
    // For instance nodes (subgraph instances, library nodes):
    // reference to the source node id. Empty = standalone node.
    std::string instanceOf;
    // For subgraph nodes: reference to the GraphId hosting the
    // subgraph's internal nodes. Empty = not a subgraph node.
    GraphId     subgraph;
    // For tool-managed nodes (e.g. paint preview): the tool id that
    // owns the node's lifecycle. Empty = user-owned.
    std::string managedBy;
};

struct ConnectionData {
    ConnectionId id;
    NodeId       fromNodeId;
    PortId       fromPortId;
    NodeId       toNodeId;
    PortId       toPortId;
    // Tool-managed connection (e.g. layer-filter pipeline glue) —
    // hidden from default UI listings, skipped by some validation.
    bool         managed = false;
};

// Outcome of `Connect`. On success with `replacedConnectionId` set,
// the named connection was auto-disconnected (input ports take one
// connection — connecting a new source displaces the old).
struct ConnectResult {
    bool         success = false;
    // Empty when no replacement happened, otherwise the id of the
    // connection that was atomically removed to make room.
    ConnectionId replacedConnectionId;
    // Human-readable reason on failure (binding logs / propagates).
    std::string  reason;
};

// Pipeline epoch snapshot (AGR P3, spec C2 crossing 1). A plain copy
// of everything the pipeline's execute pass reads: topological order,
// topology generation, per-node data, and resolved inbound connections
// per node (insertion order). An epoch captures this once at start and
// never touches the live GraphCore again — the prerequisite for moving
// the pass onto the eval thread. Deliberately a full copy, not COW:
// hundreds of nodes × small structs + params strings is microseconds
// (spec "Simplicity guardrails").
struct GraphPipelineSnapshot {
    uint64_t                             topologyGeneration = 0;
    std::vector<NodeId>                  topoOrder;
    std::unordered_map<NodeId, NodeData> nodes;
    std::unordered_map<NodeId, std::vector<ConnectionData>> inboundByNode;
};

// CanConnect result. Distinguished from `ConnectResult` because it's
// queried during port-drag hover for UI feedback without mutating.
struct CanConnectResult {
    bool ok = false;
    // If true, `Connect` would atomically remove this connection
    // before adding the new one (input-port "one connection" rule).
    ConnectionId replacesConnectionId;
    // If true, the source and target types differ but the numeric-
    // family coercion table allows the connection (UI shows a hint).
    bool needsCoercion = false;
    // Human-readable reason on failure.
    std::string reason;
};

// Change events. Emitted to the single OnChange callback set on the
// handle. The `kind` discriminator drives the consumer's switch; the
// other fields carry the payload relevant to that kind.
struct GraphChangeEvent {
    enum class Kind : uint8_t {
        NodeAdded,
        NodeRemoved,
        NodeMoved,           // x / y changed only
        NodeResized,         // width / height / rotation
        NodeLabelChanged,
        NodeParamsChanged,   // params OR per-instance ports (SetNodePorts)
        NodeFlagsChanged,    // hidden / minimal / exported / managedBy
        ConnectionAdded,
        ConnectionRemoved,
        BulkChange,          // setGraph / clear / multi-mutation batch
    };
    Kind         kind;
    NodeId       nodeId;        // NodeAdded/Removed/Moved/Resized/Label/Params/Flags
    ConnectionId connectionId;  // ConnectionAdded/Removed
    NodeId       fromNodeId;    // ConnectionAdded/Removed (cached for routing)
    NodeId       toNodeId;      // ConnectionAdded/Removed (cached for routing)
    // For `NodeParamsChanged`: the specific param keys the caller signaled
    // as changed. Empty means "unknown / treat all as changed" — consumers
    // (e.g. PipelineEngine post-#141 P3) can use a populated list to skip
    // invalidation of unaffected derived state. JS callers pass the hint
    // through `SetNodeParams(id, paramsJson, changedKeys)` — when omitted,
    // this stays empty. Unused for other event kinds. (#155)
    std::vector<std::string> changedKeys;
};

class GraphCore {
public:
    // Lifecycle
    //
    // Caller provides the id (production: `GraphRegistry::Create`
    // generates one; tests pass any unique string).
    static std::unique_ptr<GraphCore> Create(const GraphId& id);
    ~GraphCore();

    GraphCore(const GraphCore&) = delete;
    GraphCore& operator=(const GraphCore&) = delete;
    GraphCore(GraphCore&& other) noexcept;
    GraphCore& operator=(GraphCore&& other) noexcept;

    // Identity
    GraphId Id() const;

    // Schema (validation table)
    //
    // Pushed by JS at node-type registration. Validation queries
    // (CanConnect, WouldCreateCycle, IsTimeNode) consult this table
    // first; falls back to the node's `portsJson` for dynamic-port
    // types not in the schema. Calling Register* a second time for
    // the same type replaces the prior entry (hot-reload friendly).
    void RegisterNodeType(const NodeTypeSchema& schema);
    void UnregisterNodeType(const NodeType& type);
    std::optional<NodeTypeSchema> GetNodeTypeSchema(const NodeType& type) const;

    // Node mutations
    //
    // All mutations return false on validation failure (duplicate id,
    // missing target, etc.) and emit a change event on success. The
    // event fires synchronously before the call returns.
    bool AddNode(const NodeData& node);
    bool RemoveNode(const NodeId& id);  // cascades — removes incident connections
    bool MoveNode(const NodeId& id, float x, float y);
    bool ResizeNode(const NodeId& id,
                    std::optional<float> width,
                    std::optional<float> height,
                    std::optional<float> rotation);
    bool SetNodeLabel(const NodeId& id, const std::string& label);
    // `changedKeys` is an optional hint — when populated, it's propagated
    // onto the emitted `NodeParamsChanged` event so subscribers can
    // skip invalidation of derived state that doesn't depend on those
    // keys. When omitted, the event's `changedKeys` is empty and
    // consumers must treat it as "everything changed". (#155)
    bool SetNodeParams(const NodeId& id, const std::string& paramsJson,
                       std::vector<std::string> changedKeys = {});
    bool SetNodePorts(const NodeId& id, const std::string& portsJson);
    bool SetNodeFlags(const NodeId& id, bool hidden, bool minimal, bool exported);
    bool SetNodeManagedBy(const NodeId& id, const std::string& managedBy);

    // Bulk replace. Clears state and applies the snapshot atomically.
    // Used by .mage load and document switch. Emits a single
    // `BulkChange` event regardless of node count. `keepView`: a node
    // already here keeps its view fields (position, size, rotation,
    // label, hidden, minimal), for a writer that owns topology and
    // params but not the board's view (the pipeline's pushes, #1126).
    bool SetGraph(const std::vector<NodeData>& nodes,
                  const std::vector<ConnectionData>& connections,
                  bool keepView = false);

    // Connection mutations
    ConnectResult Connect(const ConnectionData& conn);
    bool          Disconnect(const ConnectionId& id);
    // Atomic swap: remove `oldId`, add `newConn`. Equivalent to
    // Disconnect + Connect but fires a single batched event (avoids
    // the transient missing-input state the JS-side
    // replaceConnection was added to prevent).
    ConnectResult ReplaceConnection(const ConnectionId& oldId,
                                    const ConnectionData& newConn);

    // Queries
    // Monotonic counter bumped by every topology-affecting mutation
    // (anything that invalidates the adjacency/topo-order caches). The
    // pipeline's epoch slicing uses it to detect mid-epoch topology
    // changes (AGR P2.2a).
    uint64_t TopologyGeneration() const;

    // Content hash of THIS level (#877): what its nodes compute and how they
    // are wired (each node's id, type, params, ports, exported flag and
    // instanceOf; each connection's endpoints), never where nodes sit, their
    // size or label. Every content mutation folds its change in on the
    // owning thread and publishes the whole new value at once, so a pass
    // reading a live child graph off-main never sees half an edit. A
    // Subgraph link's id is not in it: the pipeline folds the linked child
    // graph's own hash in instead (LinkedSubgraphs).
    uint64_t ContentHash() const;
    // Every node in creation order, read in place (no copy), with its term
    // of ContentHash: a reader diffing the graph after a SetGraph compares
    // these instead of each node's params. Kept from the SetGraph that
    // computed them, so the walk after one hashes nothing. The references
    // last until the next mutation.
    void ForEachNode(const std::function<void(const NodeData&, uint64_t content)>& fn) const;
    // Every connection in creation order, read in place.
    void ForEachConnection(const std::function<void(const ConnectionData&)>& fn) const;
    // The child graphs this level's Subgraph nodes link to, sorted, published
    // whole with each change. Never null.
    std::shared_ptr<const std::vector<GraphId>> LinkedSubgraphs() const;

    std::optional<NodeData>       GetNode(const NodeId& id) const;
    // A node's label and type, read in place (no params copy); false when
    // it is not here.
    bool GetNodeLabel(const NodeId& id, std::string& label, std::string& type) const;
    std::optional<ConnectionData> GetConnection(const ConnectionId& id) const;
    std::vector<NodeId>           ListNodeIds() const;
    std::vector<ConnectionId>     ListConnectionIds() const;
    size_t                        NodeCount() const;
    size_t                        ConnectionCount() const;
    bool                          HasNode(const NodeId& id) const;
    bool                          HasConnection(const ConnectionId& id) const;

    // Indexed queries (G1: O(1) via maintained indices)
    //
    // Connections into / out of a specific node. Returned in
    // insertion order; the slice is a copy (don't hold a reference).
    std::vector<ConnectionId> ConnectionsToNode(const NodeId& id) const;
    std::vector<ConnectionId> ConnectionsFromNode(const NodeId& id) const;
    std::vector<ConnectionId> ConnectionsToPort(const NodeId& nodeId, const PortId& portId) const;
    std::vector<ConnectionId> ConnectionsFromPort(const NodeId& nodeId, const PortId& portId) const;

    // Topology queries (G2: derived indices)
    //
    // Transitive adjacency. Maintained incrementally on mutation —
    // no recomputation per query. `transitive=false` returns direct
    // neighbours only. Returned slice does not include the source node.
    std::vector<NodeId> DownstreamNodes(const NodeId& id, bool transitive = true) const;
    std::vector<NodeId> UpstreamNodes(const NodeId& id, bool transitive = true) const;
    // Topological order over the current graph. Returns empty vector
    // when a cycle is present (call `WouldCreateCycle` first to test).
    std::vector<NodeId> TopologicalOrder() const;
    // True if `nodeId` has a registered schema with isTimeDependent.
    // Used by the playback dirty walk.
    bool IsTimeNode(const NodeId& nodeId) const;
    // True when any node in `nodeId`'s upstream transitive closure
    // has a registered schema with `isTimeDependent`. Conservative
    // overestimate of the JS-side `filterTimeDependentNodeIds` set
    // (which is filter-port-scoped on image nodes). Filter-port-
    // aware traversal is a planned refinement once `PortDef` carries
    // an `isFilterPort` flag — until then, callers get a superset.
    // Cached; invalidated on graph mutation.
    bool HasUpstreamTimeDependent(const NodeId& nodeId) const;

    // Validation (G3)
    //
    // Pure queries — no mutation. Safe to call at port-drag-hover
    // rate. ArePortTypesCompatible follows the numeric-family
    // coercion table in `js/src/graph-model/validation.ts`.
    bool ArePortTypesCompatible(PortType source, PortType target) const;
    bool NeedsCoercion(PortType source, PortType target) const;
    // Full connection-validity check: same as the JS
    // `canConnect(source, target, connections)` function. Returns
    // the proposed replacement connection (if any) so the caller
    // can preview the displacement.
    CanConnectResult CanConnect(const NodeId& fromNodeId, const PortId& fromPortId,
                                const NodeId& toNodeId,   const PortId& toPortId) const;
    // True if adding the edge `fromNodeId → toNodeId` would close a
    // cycle. Implemented as a lookup in `toNodeId`'s precomputed
    // downstream transitive closure (built lazily via
    // `EnsureAdjacency`) for `fromNodeId`. O(1) amortized after the
    // first call; O(V + E) on cache miss.
    bool WouldCreateCycle(const NodeId& fromNodeId, const NodeId& toNodeId) const;

    // Subscription (G4)
    //
    // Single callback per handle. Set once at graph creation,
    // typically. Replacing the callback is safe and idempotent.
    // Mutations dispatch synchronously before returning.
    using ChangeCallback = std::function<void(const GraphChangeEvent&)>;
    void SetChangeCallback(ChangeCallback cb);
    void ClearChangeCallback();

    // Bulk read for snapshotting (G4)
    //
    // The JS UI re-renders from immutable snapshots. After a
    // BulkChange / first mount, the UI calls these to materialize
    // its view. For per-event updates it consults the event +
    // GetNode / GetConnection.
    std::vector<NodeData>       SnapshotNodes() const;
    std::vector<ConnectionData> SnapshotConnections() const;

    // Pipeline epoch snapshot (AGR P3). One call captures the full
    // read surface of an execute pass; see GraphPipelineSnapshot.
    GraphPipelineSnapshot Snapshot() const;

private:
    friend class GraphRegistry;  // sets the registry observer on each graph
    explicit GraphCore(std::unique_ptr<GraphCoreImpl> impl);
    std::unique_ptr<GraphCoreImpl> _impl;
};

// GraphRegistry — owns every GraphCore in the App; one instance per
// `App`. JS reaches it via `magerie.graph.*`. Mirrors the
// CanvasRegistry pattern: string-keyed unique_ptr ownership, opaque
// id handed to JS.
//
// Most apps will have one root GraphCore per document. Subgraph
// instances each get their own GraphCore (linked via a node's
// `subgraph` field), so a typical loaded document has one + a few
// subgraphs.
class GraphRegistry {
public:
    GraphRegistry();
    ~GraphRegistry();

    GraphRegistry(const GraphRegistry&) = delete;
    GraphRegistry& operator=(const GraphRegistry&) = delete;

    // Production factory: generates a unique id, constructs the
    // graph, registers, returns a borrowed pointer (the registry
    // retains ownership).
    GraphCore* Create();

    // Register a pre-built graph (used by .mage load + tests). The
    // graph's id must already be set and unique.
    GraphCore* Register(std::unique_ptr<GraphCore> graph);

    GraphCore*       Get(const GraphId& id);
    const GraphCore* Get(const GraphId& id) const;
    bool             Release(const GraphId& id);

    void   ForEach(const std::function<void(GraphCore&)>& fn);
    size_t Size() const;

    // One native listener for every graph the registry holds, now and
    // later, beside each handle's own callback (which JS owns, and sets
    // only on the graphs it subscribes to). Record Mode's take hears the
    // document through it (src/core/record/TakeRecorder.h). Runs before
    // the handle's callback, on the mutating thread. Null clears.
    using Observer = std::function<void(const GraphId& graphId, const GraphChangeEvent& event)>;
    void SetObserver(Observer observer);

private:
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
