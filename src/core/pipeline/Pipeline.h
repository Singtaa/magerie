#pragma once

// Pipeline: the native node-graph execution model (#141, P5c `e0106717`).
// Its one consumer is the JS shim `NativePipelineEngine` in `js/src/pipeline/`.
//
// Boundary: native owns *scheduler state*: dirty flags, instance state,
// output cache (GPU-texture refcounted LRU), error map, removed-node
// tombstones. The node-type registry lives JS-side, and a type without a
// native executor (ExecutorRegistry.h) runs its JS compute closure, a
// function over `{ inputs, params, gpu, context }`, through one
// `SafeJSCall` per node per execution. Executors move native one node type
// at a time; the boundary stays.
//
// Why native: every executor ends in a `magerie.gpu.*` call, and a JS
// dispatch loop costs a JS round-trip per node per frame (at scrub rate
// during parameter changes, frame rate during playback); here only JS
// executors pay one `SafeJSCall` each. The output cache is a GPU-texture
// lifecycle problem, so its policy lives with the resource.
//
// Threading: a slice (scheduling + native executors) runs on the eval lane
// when one is set (SetEvalLane), else on the main thread; its completion lands
// on the main thread. JS executors always run on the main thread.
//
// Ownership: `PipelineRegistry` (owned by App) holds the
// `std::unique_ptr<Pipeline>`. JS receives an opaque handle id and
// never owns the underlying object directly. Production has a single
// `root` instance; multiple instances are reserved for tests and
// subgraph reentry (folded into the same scheduler reentered with a
// child context, not a parallel scheduler).

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

class PipelineImpl;
class GraphCore;
class GraphRegistry;
class TextureRegistry;
class TaskQueue;

using PipelineId = std::string;
using NodeId     = std::string;
using PortId     = std::string;
using ConnId     = std::string;

// Output handle
//
// One per output port per node-execute pass. The `textureId` is a
// retained reference into the renderer's TextureRegistry; the cache
// owns the retain count and releases on eviction. Non-texture
// outputs (scalars, colors) carry `valueJson` instead — opaque JSON
// the executors decode.
//
// `transient` (#936): not an answer. The executor's read failed for now
// (a drive not mounted, a share hiccup, a decode the GPU refused), and
// the output stands in for what it could not read. The cache keeps the
// entry, since the board and downstream show it, but never serves it as
// a hit, so the next run asks again. An output built from a transient
// input is transient too. "There is no such thing" is an answer and
// never transient.
struct NodePortOutput {
    PortId      portId;
    std::string textureId;   // empty when this port produces non-texture output
    std::string valueJson;   // empty when this port produces a texture
    // A native object the output holds a reference to, other than a texture
    // (docs/design/3d-mesh.md, 6): `handleKind` names its registry ("mesh":
    // a MeshRegistry snapshot), `handleId` the object. Eviction hands it to
    // the owner as it does a textureId, and the owner releases it by kind.
    std::string handleKind;
    std::string handleId;
    uint32_t    byteSize = 0; // estimated GPU/CPU footprint, for LRU accounting
    bool        transient = false;
};

// Dirty state
//
// Mirrors the JS `NodeDirtyState` enum. A node is dirty when its
// params or any upstream output changed since its last execute.
enum class NodeDirtyState : uint8_t {
    Clean,           // last execute produced current outputs
    Dirty,           // needs re-execute
    Executing,       // execute is in progress
    Errored,         // last execute failed; error message in errorMap
};

// Execution context
//
// Per-execute scratch state passed to each executor. The native side
// builds this for each node and hands it to the JS executor callback
// via `SafeJSCall`. The JS executor returns `NodePortOutput[]`.
struct ExecuteRequest {
    NodeId                          nodeId;
    std::string                     nodeType;          // factory key
    std::string                     paramsJson;        // opaque params blob
    std::vector<NodePortOutput>     inputs;            // resolved from upstream cache
    uint32_t                        outputWidth  = 0;
    uint32_t                        outputHeight = 0;
    // The graph's Working Size (SetWorkingScale): 1 at Full. outputWidth /
    // outputHeight already carry it; a node whose work is sized by
    // something other than its picture (a mesh grid) multiplies by it.
    double                          workingScale = 1.0;
    double                          time         = 0.0;
    bool                            isPlaying    = false;
    // Monotonic per-dispatch token (AGR P2.3a). An async settlement must
    // present the seq of the dispatch that produced it; a parked node
    // re-dispatched in the meantime has a newer seq, so the stale
    // settlement is dropped even when the cache key happens to match
    // again (params changed and changed back, or changed before the
    // re-dispatch recomputed the same key).
    uint64_t                        dispatchSeq  = 0;
    // True when this dispatch is an interior of a FILTER-style child graph
    // (RunFilterChildGraph / RunTransitionChildGraph) rather than ordinary
    // subgraph re-entry (#462). Such interiors are evaluated as per-frame
    // pure functions with no UI attached, so a JavaScript node in one can
    // never receive the explicit Run its manual arming model waits for and
    // would emit empty outputs forever (rendering WHITE downstream). The JS
    // executor treats this as an arm trigger.
    bool                            isFilterInterior = false;
    // #1060: a filter fed a video. Set when the node type follows its input
    // (NodeTypeSchema::followsInput) and an image input carries a video
    // descriptor. The binding skips the native executor twin, and JS lowers
    // the node: its image outputs become the input's video plus one region
    // step, run per frame by RunRegion. `graphId` is the graph the node lives
    // in, and `videoInputs` the wires that carry the videos, in port order.
    bool                            videoFed = false;
    std::string                     graphId;
    struct VideoInput {
        PortId toPortId;
        NodeId fromNodeId;
        PortId fromPortId;
    };
    std::vector<VideoInput>         videoInputs;
    // Each wired input's source node: its label and type, for a node type
    // that reads them (the Scene names an object for the node wired in;
    // SetLabelReaderTypes). Never in the cache key, so a
    // label edit changes no key; the engine re-runs those nodes itself on a
    // label edit (NativePipelineEngine.relabelNode).
    struct InputSource {
        PortId      toPortId;
        std::string label;
        std::string type;
    };
    std::vector<InputSource>        inputSources;
};

// Cache key
//
// Content-addressed key (the JS `hashParams.ts` it once mirrored is deleted).
// Native computes this from the input hashes + paramsHash + output
// size; lookup is by the full key. The cache is content-addressed:
// inputsHash folds each resolved input's content identity (textureId /
// valueJson) in alongside the connection ids (#287 item 9), so two
// identical executes with identical inputs hit the cache AND an
// upstream re-execute invalidates every downstream key structurally.
// `time` is NOT part of the key — time-driven nodes are self-evicted
// by the JS shim's invalidateTimeNodes each tick.
struct CacheKey {
    std::string nodeType;
    std::string paramsHash;
    std::string inputsHash;
    uint32_t    outWidth  = 0;
    uint32_t    outHeight = 0;
};

// Event payloads
//
// Single `OnChange` callback (mirrors GraphCore / ActionLog / Session
// / Canvas pattern). Consumers dispatch on `kind`.
enum class PipelineEventKind : uint8_t {
    NodeAdded,
    NodeRemoved,
    NodeDirty,           // marked dirty (params changed, upstream changed, etc.)
    NodeExecuting,       // about to invoke executor
    NodeExecuted,        // executor completed successfully
    NodeErrored,         // executor threw or returned an error
    NodeCacheHit,        // executor skipped — cache lookup succeeded
    OutputEvicted,       // cache eviction: `textureId` and / or `handleKind` + `handleId`
    ExecutionStarted,    // doExecute pass entered
    ExecutionCompleted,  // doExecute pass exited (success or abort)
    ExecutionAborted,    // cancel() called mid-pass
    InstanceStateChanged,
};

struct PipelineEvent {
    PipelineEventKind kind = PipelineEventKind::NodeAdded;
    NodeId            nodeId;
    std::string       textureId;       // OutputEvicted only
    std::string       handleKind;      // OutputEvicted only: a native handle's kind ("mesh")
    std::string       handleId;        // OutputEvicted only
    std::string       errorMessage;    // NodeErrored only
    std::string       stateKey;        // InstanceStateChanged only
};

// Configuration
struct PipelineConfig {
    bool     autoExecute        = true;
    uint32_t debounceMs         = 100;
    uint32_t defaultOutputWidth  = 1024;
    uint32_t defaultOutputHeight = 1024;
    double   sliceBudgetMs      = 4.0;   // per-frame epoch slice budget (AGR P2.5)
    uint64_t maxCacheBytes      = 512ull * 1024 * 1024;  // 512 MiB
    uint32_t maxCacheEntries    = 100;
    uint32_t maxRemovedInstanceStates = 20;  // tombstone LRU cap
};

// Executor callback (P4)
//
// Set by JS via `magerie.pipeline.setExecutor(handle, fn)`. Called
// from the native scheduler for each dirty node in topological
// order. The callback is responsible for the GPU work — the native
// scheduler doesn't know anything about node-type semantics.
//
// Return shape: a list of port outputs (texture ids retained by the
// callback; the cache adopts ownership and releases on eviction).
// An empty result with `errorMessage` populated signals failure;
// the scheduler will mark the node errored, skip its downstream
// subgraph, and emit `NodeErrored`. An output marked `transient` is a
// success the next run asks again (see NodePortOutput).
struct ExecutorResult {
    std::vector<NodePortOutput> outputs;
    std::string                 errorMessage;  // empty on success
    // Suspend/resume contract (AGR P2.3a, #304): true when the executor
    // returned a genuinely-pending promise. The scheduler parks the node
    // (no cache write, state stays Executing) and the result arrives
    // later via CompleteAsyncNode / FailAsyncNode.
    bool                        pending = false;
};
using ExecutorCallback = std::function<ExecutorResult(const ExecuteRequest&)>;

// Pipeline class
class Pipeline {
public:
    static std::unique_ptr<Pipeline> Create(const PipelineId& id,
                                            const PipelineConfig& config);
    ~Pipeline();
    Pipeline(const Pipeline&) = delete;
    Pipeline& operator=(const Pipeline&) = delete;

    const PipelineId& Id() const;

    // Executor registration (P4)
    void SetExecutorCallback(ExecutorCallback callback);

    // Topology binding
    //
    // Pipeline reads node ids + connection ids + topo order from the
    // bound GraphCore handle (P3 already shipped). `BindGraph` stores
    // the graphId and the registry, and NOTHING ELSE: every read
    // re-resolves the GraphCore through the registry, because a
    // released graph would otherwise leave a bound pipeline holding a
    // dangling pointer it keeps ticking on (#655). Binding an id the
    // registry does not hold is legal and inert - the pipeline runs
    // nothing until that id exists.
    //
    // Future P4 extension: subscribe to GraphCore events so node-add
    // / param-change / connection-mutate flag nodes dirty
    // automatically. For now the JS layer calls `MarkNodeDirty`
    // explicitly when it mutates the graph.
    void BindGraph(const std::string& graphId, GraphRegistry* registry = nullptr);
    const std::string& BoundGraphId() const;

    // Execution
    //
    // Execute returns immediately; the actual pass runs on the main
    // thread asynchronously (debounced via `debounceMs`). To run
    // synchronously (tests, explicit user trigger), call
    // `ExecuteNowForTests` which bypasses the debounce.
    void Execute();
    void ExecuteNowForTests();
    // Budgeted epoch slicing (AGR P2.2a): consume the pending work as an
    // epoch, one budget-bounded slice per call. Returns true when the
    // epoch finished (completed, aborted by a topology change, or
    // cancelled). The shim drives one slice per timer tick so heavy
    // chains never block the frame for a whole pass.
    bool ExecuteSlice(double budgetMs);
    // Native latest-wins scheduler (AGR P2.5)
    //
    // Mutations call RequestExecution(); App::Update calls Tick() once
    // per frame. Tick applies the leading/trailing/max-wait policy
    // (formerly the shim's AGR-INTERIM JS scheduler) and runs at most
    // one budget-bounded slice per frame. A request landing mid-epoch
    // restarts it (latest wins; content-keyed cache hits make the
    // re-walk cheap). The P3 eval thread consumes exactly this shape:
    // Tick() enqueues instead of running inline.
    void RequestExecution();
    // The next hop of a running wave (an async settle, a deferred cone
    // re-dirtied, #1314): like RequestExecution, without the debounce.
    void RequestResume();
    // Main thread, after an async settle (#1314, PipelineWaves::ReleaseHops):
    // the ready nodes below it run now, unless a gesture is on.
    void RunReleaseHops(const NodeId& settled);
    // A drag is on, from the gesture fast lane's start to its end, however it ends.
    void SetGestureActive(bool on);
    bool IsGestureActive() const;
    void Tick();
    // True while Tick has work to pace: a request waiting out its debounce,
    // or an epoch with slices left that is not in flight on the eval lane
    // (that completion wakes the main loop itself). App::WantsFrame.
    bool WantsTick();
    // True while a Tick's slice is running on the eval lane and its
    // completion has not been processed yet. Only the test tick binding
    // needs it (#671): a caller driving ticks by hand has to know when
    // this tick's work has landed, which App::Update learns implicitly
    // by coming round again next frame.
    bool IsEpochInFlight() const;
    struct SchedulerStats {
        uint64_t epochsStarted = 0;
        uint64_t slicesRun     = 0;
    };
    SchedulerStats GetSchedulerStats() const;
    // Sums over every pipeline in the process, monotonic, any thread (#961):
    // a wait that gives up reads them at its start and end, so it can say
    // whether the scheduler ran and whether parked executors came back.
    // Every park ends settled (CompleteAsyncNode, FailAsyncNode, the
    // off-main hop) or superseded by a fresher dispatch.
    struct GlobalCounters {
        uint64_t epochsStarted   = 0;
        uint64_t slicesRun       = 0;
        uint64_t asyncParked     = 0;
        uint64_t asyncSettled    = 0;
        uint64_t asyncSuperseded = 0;
        uint64_t asyncHeld       = 0;  // parks a dragged node's newer dispatch waited for (they settle)
        uint64_t releaseHops     = 0;  // nodes run by RunReleaseHops
    };
    static GlobalCounters GetGlobalCounters();
    // The node types whose output depends on state outside their params
    // and inputs (a Mesh node's mesh). The cache key is by content and
    // leaves the node's id out, so such nodes would share one entry; a
    // node of a type named here has its id in its key. Every pipeline
    // reads the one list, at every Subgraph level. The JS node registry
    // sets it from the definitions that declare `ownState`.
    static void SetOwnStateTypes(const std::vector<std::string>& types);
    // The node types whose dispatch carries `ExecuteRequest::inputSources`
    // (each wired input's source label and type; the Scene names an object
    // for its node). Others pay nothing. One list for every pipeline, set by
    // the JS node registry from the definitions that declare
    // `readsInputLabels`.
    static void SetLabelReaderTypes(const std::vector<std::string>& types);
    // The node types whose work is an effect on state kept by their id (the
    // Scene's wired objects), not their outputs. A cache entry answers such
    // a node only on the key of its own last run: a key it ran with before
    // and has since left (a wire from A to B and back to A) runs it again,
    // or its state keeps B (#1431). One list for every pipeline, set by the
    // JS node registry from the definitions that declare `sideEffect`.
    static void SetSideEffectTypes(const std::vector<std::string>& types);
    // Tests (#980): hold an off-main slice `ms` after a pending executor
    // returns, before it relocks: a settle posted to main lands first.
    // Returns how many slices were held so far.
    static uint64_t SetParkDelayForTests(int ms);
    // Tests (#1115): the next off-main slice sleeps `ms` with its state
    // unlocked, just before it calls the executor, so a test can tear the
    // pipeline down (or swap its executor) while that call is due. One slice
    // only; returns how many slices were held so far.
    static uint64_t SetExecutorHoldForTests(int ms);
    static uint64_t ExecutorHoldsForTests();
    // Abort the active epoch (no-op when none). Emits the Completed
    // pairing event.
    void AbortEpoch();
    void Cancel();
    // True between Cancel() and the start of the next execute pass.
    // Executors poll this (via the JS binding) inside long dispatch
    // loops; it becomes load-bearing once cancellation can arrive
    // mid-pass (AGR P2 eval thread).
    bool IsCancelRequested() const;

    // Batched settle delivery (AGR P2.4, audit B8). When a sink is
    // registered, executed/cache-hit settles accumulate with their
    // outputs INLINE (copied from the cache entry at settle time) and
    // flush ONCE per slice end / sync-pass end / async settle — one JS
    // crossing per frame instead of one per node, and the consumer
    // never queries outputs back port-by-port. Without a sink (raw
    // handles, tests) the per-node NodeExecuted/NodeCacheHit events
    // keep firing exactly as before.
    struct SettledNode {
        NodeId                      nodeId;
        bool                        fromCache = false;
        std::vector<NodePortOutput> outputs;
    };
    using BatchSink = std::function<void(const std::vector<SettledNode>&)>;
    void SetBatchSink(BatchSink sink);
    /** The settles a pass has queued so far, delivered now: a JS executor then
     *  reads what JS was told of the nodes above it (a fed filter, the live
     *  video of the one above). Called by the binding before a JS dispatch. */
    void DeliverPendingSettles();

    // Async-executor settlement (AGR P2.3a). Delivers a parked node's
    // result. Two staleness gates, both required: the dispatch seq must
    // match the park (a re-dispatch supersedes older settlements), and
    // the dispatch-time cache key must still equal the key re-derived
    // from current params/inputs/size. A stale settlement is dropped and
    // the node left dirty for the next pass — latest wins.
    void CompleteAsyncNode(const NodeId& nodeId, uint64_t dispatchSeq, std::vector<NodePortOutput> outputs);
    void FailAsyncNode(const NodeId& nodeId, uint64_t dispatchSeq, const std::string& message);

    void SetAutoExecute(bool enabled);
    void SetDebounceMs(uint32_t ms);

    // Native executor interception (AGR P3.2). Per-PIPELINE switch,
    // default on: the binding's executor callback consults the App's
    // ExecutorRegistry first only when this is set. Tests that stub a
    // covered node type's JS executor (custom resolvers, raw-handle
    // executor callbacks) turn it off so their stubs actually run; the
    // App-wide per-kernel flag (ExecutorRegistry::SetEnabled) stays the
    // production revert mechanism.
    void SetNativeExecutorsEnabled(bool enabled);
    bool NativeExecutorsEnabled() const;

    // Native subgraph re-entry (AGR P5.1.2, #321). Per-PIPELINE switch,
    // default OFF: when set, a node linked to a child GraphCore (its
    // `subgraph` field, populated by the JS child-graph shadow) runs its
    // interior through THIS scheduler re-entered with a child context —
    // each interior node dispatched + cached individually by its bare
    // UUID — instead of the JS `executeSubgraph` fallback (which the
    // node's "subgraph" executor still owns while this is off). Falls
    // through to the JS executor when the child graph isn't registered.
    // P5.1.3 flips the default on and deletes the JS fallback.
    void SetNativeSubgraphEnabled(bool enabled);
    bool NativeSubgraphEnabled() const;

    // Run a filter child graph: one image in, one image out (AGR
    // P5.1.x, #322). The JS-callable native entry point that replaces
    // the JS `executeFilterSubgraph` mini-scheduler for an Image node's
    // per-layer filters. `childGraphId` is the mirrored child GraphCore
    // for the filter's subgraph node (from the child-graph shadow);
    // `inputTextureId` is injected into the child's single exported-
    // input interior (empty / pure-generator filters inject nothing).
    // Returns the single exported-output interior's texture id, RETAINED
    // once for the JS caller (it owns +1 and releases once); "" on
    // failure (no child graph / no output) which the caller treats as a
    // pass-through. Re-enters THIS scheduler so interiors share the same
    // content cache + instance state as the root graph.
    std::string RunFilterChildGraph(const std::string& childGraphId,
                                    const std::string& inputTextureId,
                                    uint32_t width, uint32_t height,
                                    const double* timeOverride = nullptr);
    // Transition child graph (#456 / #419 V3b): two image inputs + a
    // progress number, one image out. `outNodeId` / `inNodeId` /
    // `progressNodeId` name the exported-input interiors explicitly
    // (resolved by JS from the subgraph's portSlots manifest;
    // progressNodeId may be ""). Same retained-output / "" -on-failure
    // contract as RunFilterChildGraph.
    std::string RunTransitionChildGraph(const std::string& childGraphId,
                                        const std::string& outTextureId,
                                        const std::string& inTextureId,
                                        const std::string& outNodeId,
                                        const std::string& inNodeId,
                                        const std::string& progressNodeId,
                                        double progress,
                                        uint32_t width, uint32_t height,
                                        const double* timeOverride = nullptr);
    // A board region, one frame (#1060): the nodes of graph `graphId` between
    // the bound input ports and `exit`, run on the bindings at `time`. The
    // live-frame service calls it for a filter fed a video. Board nodes share
    // this scheduler's per-node state with the board's own pass, so the
    // region runs on a private copy under other ids (rebuilt when the graph's
    // content changes). An input a region node takes from outside the region
    // reads the board's current value. Same retained-output / "" -on-failure
    // contract as RunFilterChildGraph.
    struct RegionBinding {
        NodeId      nodeId;
        PortId      portId;
        std::string textureId;   // empty: a number binding
        uint32_t    width = 0;
        uint32_t    height = 0;
        double      number = 0;
    };
    std::string RunRegion(const std::string& graphId,
                          const std::vector<RegionBinding>& bindings,
                          const NodeId& exitNodeId, const PortId& exitPortId,
                          uint32_t width, uint32_t height, double time);
    // The same run, also handing back what entered each probed input of a
    // region node (a binding's frame, a wire from a region node, or a board
    // side input), retained for the caller as the output is; "" for a probe
    // nothing entered. An input readout reads its node's input this way: a
    // fed Levels' histogram (#1060).
    struct RegionProbe {
        NodeId nodeId;
        PortId portId;
    };
    std::string RunRegion(const std::string& graphId,
                          const std::vector<RegionBinding>& bindings,
                          const NodeId& exitNodeId, const PortId& exitPortId,
                          uint32_t width, uint32_t height, double time,
                          const std::vector<RegionProbe>& probes, std::vector<std::string>& probed);
    // Signal child graph (docs/signal-design.md): one valueJson in, one
    // valueJson out. The most GENERAL of the three - no textures at all -
    // and the narrowest use of the same injection the transition path
    // already does for its progress number.
    //
    // A clip's signal subgraph is referenced, not wired, for the same
    // reason a live filter is: the timeline would have to feed it its own
    // clip media and read a channel back, which is a cycle. `inNodeId` /
    // `outNodeId` name the exported interiors (resolved by JS from the
    // subgraph's portSlots manifest). Returns "" when the child graph or
    // the interiors are missing, or the output carried no valueJson.
    //
    // SYNCHRONOUS, like its two siblings: an interior that parks produces
    // nothing here, which is why Audio Level caches its decode JS-side
    // instead of awaiting it.
    std::string RunSignalChildGraph(const std::string& childGraphId,
                                    const std::string& inNodeId,
                                    const std::string& inValueJson,
                                    const std::string& outNodeId,
                                    const double* timeOverride = nullptr);
    void SetTextureRegistry(TextureRegistry* r);
    bool IsOnMainThread() const;
    void SetNodePaintSessionActive(const NodeId& nodeId, bool active);
    void SetEvalLane(TaskQueue* lane);

    // Dirty tracking
    //
    // Most dirty propagation is automatic via graph subscription. The
    // explicit methods let callers force a re-run (e.g., a brush
    // commit on an Image node marks the node dirty so downstream
    // filters re-execute).
    void MarkNodeDirty(const NodeId& nodeId);
    void MarkAllDirty();
    NodeDirtyState GetNodeState(const NodeId& nodeId) const;
    std::string    GetNodeError(const NodeId& nodeId) const;
    // The inputs a clean node's answer waits for (#1402): it had nothing on
    // them, so it answered empty. Empty when it waits for none.
    std::vector<std::string> GetNodeWaiting(const NodeId& nodeId) const;

    // Output access
    std::optional<NodePortOutput> GetNodeOutput(const NodeId& nodeId,
                                                const PortId& portId) const;

    // A Subgraph interior node's output as the board's own pass made it
    // (#874). `path` is the chain of Subgraph wrapper ids from the root board
    // down to the one whose inside holds `nodeId`. An instance has its own
    // rows. Interior outputs cache under bare interior ids that every run of
    // a child graph shares, so this, not GetNodeOutput, is the way to read
    // one from the root. Null until that wrapper's inside has run on a board
    // pass.
    std::optional<NodePortOutput> GetInteriorOutput(const std::vector<NodeId>& path,
                                                    const NodeId& nodeId,
                                                    const PortId& portId) const;
    struct InteriorTableStats {
        uint32_t paths = 0;
        uint32_t retainedTextures = 0;
    };
    InteriorTableStats GetInteriorTableStats() const;

    // Output sizing
    //
    // Per-node override for the dimensions the scheduler uses when
    // building cache keys and assembling `ExecuteRequest`. The JS
    // shim resolves per-node sizes (Image natural size, Resize
    // override, generator output size, upstream pass-through) and
    // pushes them via `SetNodeOutputSize`. Without an override the
    // scheduler falls back to `_config.defaultOutputWidth/Height`.
    // Size is independent of play state (AGR P5.2): play/pause never
    // changes the resolved size, so a toggle can't re-key the cache.
    // An explicit playback downscale is expressed by pushing per-node
    // overrides, never an implicit global flip.
    //
    // `width == 0 || height == 0` clears the override.
    void SetNodeOutputSize(const NodeId& nodeId, uint32_t width, uint32_t height);
    void ClearNodeOutputSize(const NodeId& nodeId);

    // Working Size: one scale for the whole graph (1, 0.5, 0.25, 0.125), so
    // a board drags live at a fraction of the size it exports at. Every
    // resolved output size (a node's own, or the default) is multiplied by
    // it before dispatch, rounded, at least 1 px; a filter child run sized
    // to a video frame keeps the frame. The scale is in every cache key, and
    // a change marks every node dirty: going back to a scale finds its
    // entries still cached. Executors read it as ExecuteRequest::workingScale.
    // Values outside (0, 1] are clamped.
    void   SetWorkingScale(double scale);
    double WorkingScale() const;

    // Instance state
    //
    // Per-node mutable storage (used by stateful nodes like Smooth,
    // and by Image nodes for `paintCanvasTextureId:<layerId>` refs).
    // Values are opaque JSON for native; JS encodes/decodes. Setting
    // a key to empty-string clears it.
    //
    // Removed-node tombstones: when a node is removed (graph
    // mutation), its instance state moves into a tombstone LRU
    // (`maxRemovedInstanceStates` deep) so undo-delete can restore
    // it. Native preserves texture refcounts across the move — the
    // JS-side `removedNodeInstanceState` map's `retainTombstoneTextures`
    // / `releaseTombstoneTextures` lifecycle moves with it.
    void   SetNodeInstanceState(const NodeId& nodeId,
                                const std::string& key,
                                const std::string& valueJson);
    std::string GetNodeInstanceState(const NodeId& nodeId,
                                     const std::string& key) const;
    std::vector<std::string> GetNodeInstanceStateKeys(const NodeId& nodeId) const;
    void   PurgeRemovedInstanceStates();   // clear all tombstones

    // Called by P4's graph subscriber on node-remove / node-add. P1
    // exposes these as the production API because the scheduler
    // dispatcher will drive them as soon as it lands. Test code can
    // also drive them directly.
    // Returns the nodes the LRU dropped to make room, oldest first:
    // this is the one deleted-node depth, and every other holder of a
    // deleted node's undo follows it (#820 P4).
    std::vector<NodeId> TombstoneNode(const NodeId& nodeId);
    bool   RestoreTombstone(const NodeId& nodeId);  // returns true when a tombstone existed
    size_t TombstoneCount() const;

    // Cache
    //
    // Content-addressed LRU (P2). Keys are caller-built composite
    // hashes — `BuildCacheKey()` helps assemble the canonical form.
    // The scheduler (P4) will call `CacheSet` / `CacheGet` from the
    // executor dispatch loop; JS-side tests call them directly via
    // the binding.
    //
    // **GPU texture refcount.** Cache stores opaque textureId
    // strings; the scheduler / JS layer owns the retain/release
    // lifecycle. Eviction emits one `OutputEvicted` event per
    // textureId so observers can `magerie.gpu.releaseTexture`.
    // (Decoupling lets this header stay renderer-free.)
    static std::string BuildCacheKey(const std::string& nodeType,
                                     const std::string& paramsHash,
                                     const std::string& inputsHash,
                                     uint32_t outWidth, uint32_t outHeight);

    void CacheSet(const std::string& cacheKey,
                  const NodeId& nodeId,
                  std::vector<NodePortOutput> outputs,
                  uint64_t byteSize);
    bool CacheHas(const std::string& cacheKey) const;
    /** Touch the entry to most-recent + return its outputs.
     *  Empty vector when the key isn't cached. */
    std::vector<NodePortOutput> CacheGetByKey(const std::string& cacheKey);
    /** Drop a specific entry (emits OutputEvicted per texture).
     *  Returns true if the key existed. */
    bool CacheEvict(const std::string& cacheKey);
    /** Drop every entry referencing nodeId (e.g. when the node is
     *  removed). */
    void CacheEvictByNode(const NodeId& nodeId);

    void ClearCache();
    void UpdateCacheConfig(uint64_t maxBytes, uint32_t maxEntries);

    struct CacheStats {
        uint32_t entries = 0;
        uint64_t bytes   = 0;
        uint32_t hits    = 0;
        uint32_t misses  = 0;
    };
    CacheStats GetCacheStats() const;

    // External-keepalive retain/release for textures the JS side
    // wants to keep beyond the cache's LRU horizon (paint canvas
    // textures, etc.). (The deleted JS PipelineEngine had the
    // same pair.)
    void RetainTexture(const std::string& textureId);
    void ReleaseTexture(const std::string& textureId);

    // Playback / time
    void SetTime(double t);
    void SetIsPlaying(bool playing);
    double GetTime() const;
    bool   IsPlaying() const;

    // Time-driven values (mirrors JS `getTimeDrivenValues`) — returns
    // per-node JSON-encoded sample maps used by AnimationParameter
    // controls. Will likely simplify in P4 when native walks the
    // time-node set directly.
    std::vector<std::pair<NodeId, std::string>> GetTimeDrivenValues() const;

    // Subscription
    using OnChangeCallback = std::function<void(const PipelineEvent&)>;
    void SetOnChange(OnChangeCallback callback);

    // Test hooks
    // Direct seed of a node's output entries (the cache will
    // populate these from successful executor results in P2 / P4).
    // Exposed for testing the read-side query surface in P1.
    void SeedOutputForTests(const NodeId& nodeId, std::vector<NodePortOutput> outputs);
    // Direct error seed (P4 will set this from executor failures).
    void SeedErrorForTests(const NodeId& nodeId, const std::string& message);
    // Inspect the external-keepalive refcount for a texture id.
    size_t KeepaliveCountForTests(const std::string& textureId) const;

private:
    explicit Pipeline(const PipelineId& id, const PipelineConfig& config);
    std::unique_ptr<PipelineImpl> _impl;
};

// Registry
class PipelineRegistry {
public:
    PipelineRegistry();
    ~PipelineRegistry();
    PipelineRegistry(const PipelineRegistry&) = delete;
    PipelineRegistry& operator=(const PipelineRegistry&) = delete;

    Pipeline* Create(const PipelineConfig& config);
    Pipeline* Register(std::unique_ptr<Pipeline> pipeline);
    Pipeline* Get(const PipelineId& id);
    const Pipeline* Get(const PipelineId& id) const;
    bool Release(const PipelineId& id);
    void ForEach(const std::function<void(Pipeline&)>& fn);
    size_t Size() const;

private:
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
