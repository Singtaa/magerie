#include "pipeline/Pipeline.h"
#include "pipeline/PipelineRegion.h"
#include "pipeline/PipelineInteriorTable.h"
#include "pipeline/PipelineNodeTypes.h"
#include "pipeline/PipelineDrivenParams.h"
#include "pipeline/PipelineWaves.h"
#include "pipeline/PipelineDispatchContext.h"

#include "graph/GraphCore.h"
#include "async/MainThreadQueue.h"
#include "renderer/TextureRegistry.h"
#include "async/TaskQueue.h"
#include "pipeline/PipelineOutputNotes.h"
#include "pipeline/PipelineOutputSizes.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <functional>
#include <list>
#include <memory>
#include <mutex>
#include <sstream>
#include <thread>
#include <unordered_map>
#include <unordered_set>

namespace magerie {

// Pipeline::GetGlobalCounters (#961), bumped beside each pipeline's own count.
namespace {
std::atomic<uint64_t> g_epochsStarted{0};
std::atomic<uint64_t> g_slicesRun{0};
std::atomic<uint64_t> g_asyncParked{0};
std::atomic<uint64_t> g_asyncSettled{0};
std::atomic<uint64_t> g_asyncSuperseded{0};
std::atomic<uint64_t> g_asyncHeld{0};
std::atomic<int> g_parkDelayMsForTests{0};
std::atomic<uint64_t> g_parkDelaysForTests{0};
std::atomic<int> g_executorHoldMsForTests{0};      // one off-main slice, before its executor (#1115)
std::atomic<uint64_t> g_executorHoldsForTests{0};
thread_local bool t_sliceBatchOpen = false;  // a slice holds its kernel batch open (#945)
}

// Static helper — canonical cache key string. The scheduler (P4) and
// any JS caller should build keys via this so cache hits work across
// re-execute passes.
std::string Pipeline::BuildCacheKey(const std::string& nodeType,
                                    const std::string& paramsHash,
                                    const std::string& inputsHash,
                                    uint32_t outWidth, uint32_t outHeight) {
    std::ostringstream os;
    os << nodeType << '|' << paramsHash << '|' << inputsHash
       << '|' << outWidth << 'x' << outHeight;
    return os.str();
}

// Impl

class PipelineImpl final : private PipelineWaves::Host {
public:
    PipelineImpl(const PipelineId& id, const PipelineConfig& config)
        : _id(id), _config(config),
          _mainThreadId(std::this_thread::get_id()),
          _alive(std::make_shared<std::atomic<bool>>(true)) {
        _sizes.defaultSize = { config.defaultOutputWidth, config.defaultOutputHeight };
    }

    // An eval-lane slice still out (#826): it must neither touch this
    // object again nor be delivered to it. Cancelling the token keeps a
    // queued slice from running and its completion from ever being
    // called (TaskQueue skips cancelled tasks on both sides). A slice
    // already running stops at its next node, and taking the gate waits
    // for it to leave. The worker never waits on the main thread (an
    // off-main JS executor posts and parks), so this cannot deadlock.
    // ~Pipeline runs it while its impl is still set (#1115).
    void StopEvalSlice() {
        _cancelRequested.store(true);
        _sliceCancel->store(true);
        { std::lock_guard<std::mutex> wait(*_sliceGate); }
    }

    ~PipelineImpl() {
        StopEvalSlice();
        for (auto& kv : _parkedNodes) ReleaseRetains(kv.second.epochRetainIds);
        _interiorTable.Clear();
        _alive->store(false);
    }

    const PipelineId& Id() const { return _id; }

    // Threading (AGR P3.1)
    //
    // One recursive mutex guards all scheduler/cache/state maps. Every
    // public entry point locks it; the ONLY unlock window is around
    // executor invocation in ProcessNode (GPU encode / JS dispatch must
    // not block main-thread pipeline calls once slices run on the eval
    // thread). The dirty-stamp gate re-checked after relock is the
    // defense for mutations that land inside that window. Recursive so
    // reentrant JS (executor → binding → pipeline) self-nests safely.
    //
    // Construction happens on the main thread; `OnMainThread()` routes
    // event/batch delivery: synchronous when already on main, queued
    // through MainThreadQueue otherwise (spec C2 crossing 2). `_alive`
    // guards posted lambdas against delivery after destruction — both
    // Drain() and the destructor run on the main thread, so the check
    // is race-free.
    std::unique_lock<std::recursive_mutex> LockState() const {
        return std::unique_lock<std::recursive_mutex>(_stateMutex);
    }
    bool OnMainThread() const { return std::this_thread::get_id() == _mainThreadId; }

    // Executor: shared, so a slice calling it unlocked holds its own (#1115)
    void SetExecutorCallback(ExecutorCallback cb) {
        auto next = cb ? std::make_shared<const ExecutorCallback>(std::move(cb)) : nullptr;
        auto lock = LockState();
        _executor.swap(next);
    }

    // Topology binding
    void BindGraph(const std::string& graphId, GraphRegistry* registry) {
        auto lock = LockState();
        _boundGraphId = graphId;
        _graphRegistry = registry;
    }

    // The bound graph, resolved from the registry on every use.
    //
    // NEVER cache this pointer across a call that can run JS (#655). A
    // pipeline outlives the graph it is bound to: `magerie.graph.release()`
    // destroys the GraphCore while every pipeline stays registered and keeps
    // ticking from App::Update, so a pointer resolved once at BindGraph
    // becomes a dangling read on the next frame. That is how a released root
    // graph turned into `std::length_error` out of GraphCore::Snapshot: the
    // epoch snapshot copied NodeData strings out of freed memory, and the
    // suite died only on the runs where the allocator had already handed the
    // block to somebody else.
    //
    // Cost is one hash of a short id per use, and the uses are per-tick /
    // per-pass / per-settle, never per-node. GraphBindings resolves its
    // handles the same way, for the same reason.
    GraphCore* LiveGraph() const {
        if (!_graphRegistry || _boundGraphId.empty()) return nullptr;
        return _graphRegistry->Get(_boundGraphId);
    }
    const std::string& BoundGraphId() const { return _boundGraphId; }

    // Execution (P4: synchronous topo walk + executor dispatch)
    //
    // Debounce is native (`PipelineConfig::debounceMs`, the eval thread).
    // Execute is the synchronous pass; the
    // scheduler loop is the same code path either way.
    void Execute() {
        RunExecutePass(/*requireExecutor=*/true);
        // Manual sync pass satisfies any pending request and resets the
        // idle clock (scheduler bookkeeping, AGR P2.5).
        auto lock = LockState();
        _hasPending = _resumePending = false;
        _restartRequested = false;
        _lastPassEndMs = NowMs();
    }
    void ExecuteNowForTests() {
        // Tests without an executor want the lifecycle event but no
        // dispatch. With an executor, full pass.
        RunExecutePass(/*requireExecutor=*/false);
    }
    void Cancel() {
        auto lock = LockState();
        _waves.FlushAll(LiveGraph(), *this);
        _cancelRequested.store(true);
        _hasPending = _resumePending = false;
        _restartRequested = false;
        EmitSimple(PipelineEventKind::ExecutionAborted);
    }
    bool IsCancelRequested() const { return _cancelRequested.load(); }

    // Native latest-wins scheduler (AGR P2.5)
    static double NowMs() {
        return std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count() / 1000.0;
    }

    void RequestExecution() {
        auto lock = LockState();
        const double now = NowMs();
        if (!_hasPending) _pendingSinceMs = now;
        _hasPending = true;
        _lastRequestMs = now;
        // Latest wins: a request landing mid-epoch restarts it on the
        // next Tick (the epoch's remaining nodes mostly cache-hit).
        if (_epoch.active) _restartRequested = true;
    }
    // A running wave's next hop (#1314): no debounce, which cost each JS hop 50 ms after release.
    void RequestResume() {
        auto lock = LockState();
        if (!_hasPending) _pendingSinceMs = NowMs();
        _hasPending = _resumePending = true;
        if (_epoch.active) _restartRequested = true;
    }

    bool WantsTick() {
        auto lock = LockState();
        if (!_config.autoExecute) return false;
        if (_epochInFlight.load()) return false;
        return _epoch.active || _hasPending;
    }

    void Tick() {
        bool runSlice = false;
        {
            auto lock = LockState();
            if (!_config.autoExecute) return;
            if (_epochInFlight.load()) return;  // eval-lane slice in flight
            if (_epoch.active) {
                if (_restartRequested) {
                    _restartRequested = false;
                    AbortEpoch();
                    // Fall through — the pending request starts fresh below.
                } else {
                    _stats.slicesRun++;
                    g_slicesRun.fetch_add(1, std::memory_order_relaxed);
                    runSlice = true;
                }
            }
            if (!runSlice) {
                if (!_hasPending) return;
                const double now = NowMs();
                const bool idle    = (now - _lastPassEndMs)  >= static_cast<double>(_config.debounceMs);
                const bool waited  = (now - _lastRequestMs)  >= static_cast<double>(_config.debounceMs);
                const bool starved = (now - _pendingSinceMs) >= static_cast<double>(_config.debounceMs) * 2.0;
                if (!(idle || waited || starved || _resumePending)) return;
                _hasPending = false;
                _resumePending = false;
                // The fresh epoch covers every request so far. A restart asked
                // for in the epoch before it, which then finished on its own,
                // would otherwise abort this one at its first slice, with
                // nothing pending to start another (#1377).
                _restartRequested = false;
                _stats.epochsStarted++;
                _stats.slicesRun++;
                g_epochsStarted.fetch_add(1, std::memory_order_relaxed);
                g_slicesRun.fetch_add(1, std::memory_order_relaxed);
                runSlice = true;
            }
        }
        if (!runSlice) return;

        if (_evalLane) {
            {
                auto lock = LockState();
                if (!PrepareEpochSlice()) return;
            }
            _epochInFlight.store(true);
            const double budget = _config.sliceBudgetMs;
            // The destructor cancels _sliceCancel and takes _sliceGate, so
            // neither lambda runs against a released pipeline (#826).
            auto gate = _sliceGate;
            auto cancel = _sliceCancel;
            _evalLane->Submit<bool>(
                [this, budget, gate, cancel]() -> bool {
                    std::lock_guard<std::mutex> running(*gate);
                    if (cancel->load()) return false;
                    return RunSliceBody(budget);
                },
                [this](bool done) {
                    // completionFn runs on main via _evalLane->ProcessCompletions()
                    _epochInFlight.store(false);
                    if (done) {
                        auto lock = LockState();
                        _lastPassEndMs = NowMs();
                        CatchUpWaves();
                    }
                },
                cancel,
                "pipeline-slice"
            );
        } else {
            if (ExecuteSlice(_config.sliceBudgetMs)) {
                auto lock = LockState();
                _lastPassEndMs = NowMs();
                CatchUpWaves();
            }
        }
    }

    Pipeline::SchedulerStats GetSchedulerStats() const { auto lock = LockState(); return _stats; }

    bool IsEpochInFlight() const { return _epochInFlight.load(); }

    // Batched settle delivery (AGR P2.4)
    void SetBatchSink(Pipeline::BatchSink sink) { auto lock = LockState(); _batchSink = std::move(sink); if (!_batchSink) _undelivered.clear(); }

    // One line for every batch, whichever thread made it: a settle made on main
    // waits behind a slice's posted batch, so an older picture never lands on
    // top of a newer one (#1513).
    void FlushBatch() {
        if (!_batchSink || _batch.empty()) return;
        _undelivered.push_back(std::move(_batch));
        _batch.clear();
        if (OnMainThread()) { DeliverBatches(); return; }
        // Eval thread (AGR P3.1): main takes the line (spec C2 crossing 2).
        MainThreadQueue::Post([this, alive = _alive] { if (alive->load()) DeliverBatches(); });
    }
    // Main thread, oldest first. A batch leaves the line before the sink runs:
    // the sink calls into JS, which can re-enter the pipeline.
    void DeliverBatches() {
        auto lock = LockState();
        while (_batchSink && !_undelivered.empty()) {
            const auto batch = std::move(_undelivered.front());
            _undelivered.pop_front();
            _batchSink(batch);
        }
    }

    void DeliverPendingSettles() {
        auto lock = LockState();
        // What goes to main now must not run ahead of the slice's open kernel
        // batch it reads (#945): commit it, and open another for the rest.
        if (t_sliceBatchOpen) { CommitSliceBatch(); OpenSliceBatch(); }
        FlushBatch();
    }

    // Async-executor settlement (AGR P2.3a)
    void CompleteAsyncNode(const NodeId& nodeId, uint64_t dispatchSeq, std::vector<NodePortOutput> outputs) {
        auto lock = LockState();
        // A result nobody keeps gives its textures back as an eviction does
        // (OutputEvicted: the JS owner drops its ref). Dropped silently, each
        // one leaked: a parked node outputting a texture (Flood Fill to
        // Position, #1306) lost one a superseded drag step.
        const auto drop = [&] { for (const auto& o : outputs) EmitOutputEvicted(o); };
        auto it = _parkedNodes.find(nodeId);
        if (it == _parkedNodes.end()) { drop(); return; }  // superseded or unknown park
        if (it->second.seq != dispatchSeq) { drop(); return; }  // an older dispatch settling late
        g_asyncSettled.fetch_add(1, std::memory_order_relaxed);
        const std::string dispatchKey = it->second.key;
        const uint64_t dispatchStamp = it->second.dirtyStamp;
        const bool held = it->second.held;
        std::vector<std::string> retainIds = std::move(it->second.epochRetainIds);  // capture before erase
        _parkedNodes.erase(it);
        ReleaseRetains(retainIds);

        // Latest-wins: re-derive the key from CURRENT params/inputs/size.
        // A mismatch means the world changed while the executor ran —
        // drop the result and leave the node dirty so the next pass
        // re-dispatches against fresh state.
        GraphCore* graph = LiveGraph();
        if (!graph) return;
        auto nodeOpt = graph->GetNode(nodeId);
        if (!nodeOpt.has_value()) {
            // Tripwire (#438 finding #0): a settled result for a node NOT in the ROOT
            // graph is a child-graph INTERIOR that parked (an async interior with real
            // I/O; Fix D keeps synchronous interiors from parking off-main). Its settle
            // cannot re-collect the owning wrapper, so it is not cached, and never
            // dropped silently (that leaks the settled textures): release them as an
            // eviction would (OutputEvicted, so the JS owner drops its ref) and log
            // loudly. The guard for any off-main interior execution path.
            drop();
            fprintf(stderr,
                "[pipeline] WARNING (#438 tripwire): async settle for node '%s' is "
                "not in the root graph (child-graph interior?). Result dropped, %zu "
                "output texture(s) released. A subgraph interior should not park "
                "off-main; if this fires, an interior ran async outside the main-thread "
                "re-entry path.\n",
                nodeId.c_str(), outputs.size());
            return;
        }
        const GraphView liveView{ nullptr, graph };
        const auto prep = PrepareDispatch(nodeId, *nodeOpt, liveView);
        // The dragged node's run is kept, held (ProcessNode) or not: it is the
        // newest picture there is. On Windows' test window a move's params land
        // before the settle does, so this check dropped 187 of 189 runs.
        const bool dragged = held || _waves.HoldsRun(nodeId);
        if (prep.key != dispatchKey && !dragged && !_waves.MayKeepOlder(nodeId)) {
            drop();
            MarkDirtyState(nodeId);
            EmitNode(PipelineEventKind::NodeDirty, nodeId);
            return;
        }

        InheritTransient(prep.inputs, outputs);
        const std::string answeredError = ErrorOfOutputs(outputs);
        uint64_t totalBytes = 0;
        for (const auto& o : outputs) totalBytes += o.byteSize;
        if (!answeredError.empty()) {  // shown, unless a later change already owes a run
            CacheSet(dispatchKey, nodeId, std::move(outputs), totalBytes);
            const bool redirtied = DirtyStampOf(nodeId) != dispatchStamp;
            if (redirtied) _nodeStates[nodeId] = NodeDirtyState::Dirty; else ShowErrorAnswer(nodeId, answeredError);
            CatchUpWaves();
            if (dragged && redirtied) RequestResume();
            return;
        }
        if (_batchSink) {
            _batch.push_back(Pipeline::SettledNode{ nodeId, /*fromCache=*/false, outputs });
        }
        CacheSet(dispatchKey, nodeId, std::move(outputs), totalBytes);
        // Re-dirtied in flight (#1315): the key matches while the dirtied upstream holds
        // its old output. Right for what it read: shown, and still owed a run.
        const bool redirtied = DirtyStampOf(nodeId) != dispatchStamp;
        _nodeStates[nodeId] = redirtied ? NodeDirtyState::Dirty : NodeDirtyState::Clean;
        _waves.Done(nodeId);
        _nodeErrors.erase(nodeId);
        if (_batchSink) {
            FlushBatch();  // async settles deliver immediately (batch of one)
        } else {
            EmitNode(PipelineEventKind::NodeExecuted, nodeId);
        }
        CatchUpWaves();
        // The held node's next run, on the params it has now: no pass may be
        // coming (the pen stopped, or released while the run was out).
        if (dragged && redirtied) RequestResume();
    }

    void FailAsyncNode(const NodeId& nodeId, uint64_t dispatchSeq, const std::string& message) {
        auto lock = LockState();
        auto it = _parkedNodes.find(nodeId);
        if (it == _parkedNodes.end()) return;
        if (it->second.seq != dispatchSeq) return;  // an older dispatch failing late
        g_asyncSettled.fetch_add(1, std::memory_order_relaxed);
        const bool redirtied = DirtyStampOf(nodeId) != it->second.dirtyStamp;
        const bool held = it->second.held;
        std::vector<std::string> retainIds = std::move(it->second.epochRetainIds);
        _parkedNodes.erase(it);
        ReleaseRetains(retainIds);
        // Tripwire (#438 finding #0): never silently absorb a failure for a
        // node that isn't in the root graph — a failing child-graph interior
        // that parked won't surface to its wrapper, so log it loudly. No
        // textures to release on the failure path.
        GraphCore* graph = LiveGraph();
        if (graph && !graph->GetNode(nodeId).has_value()) {
            fprintf(stderr,
                "[pipeline] WARNING (#438 tripwire): async FAILURE for node '%s' not "
                "in the root graph (child-graph interior?): %s\n",
                nodeId.c_str(), message.c_str());
        }
        // A failure on inputs a later change replaced (#1315): run it again.
        if (redirtied) {
            _nodeStates[nodeId] = NodeDirtyState::Dirty;
            CatchUpWaves();
            if (held) RequestResume();  // a held run owes the next one
            return;
        }
        _nodeStates[nodeId] = NodeDirtyState::Errored;
        _nodeErrors[nodeId] = message;
        EmitError(nodeId, message);
        CatchUpWaves();
    }

    // Inputs + content-addressed cache key for a node, exactly as the
    // execute pass dispatches it. Shared with CompleteAsyncNode, whose
    // stale check re-derives the key after an async settle (AGR P2.3a).
    struct DispatchPrep {
        std::vector<NodePortOutput> inputs;
        std::string key;
        uint32_t outW = 0;
        uint32_t outH = 0;
        double workingScale = 1.0;
        std::vector<std::string> epochRetainIds;
    };

    DispatchPrep PrepareDispatch(const NodeId& nodeId, const NodeData& node,
                                 const GraphView& view,
                                 const SubgraphContext* sgCtx = nullptr) {
        DispatchPrep prep;
        // Gather inputs by walking the view's inbound connections →
        // upstream cache. Missing upstream outputs result in an empty
        // input slot — the executor decides how to handle it.
        const auto inConns = view.InboundConnections(nodeId);
        prep.inputs.reserve(inConns.size());
        std::string inputsHashSeed;
        for (const auto& conn : inConns) {
            auto upstreamOut = GetNodeOutput(conn.fromNodeId, conn.fromPortId);
            if (upstreamOut.has_value()) {
                NodePortOutput slot = *upstreamOut;
                slot.portId = conn.toPortId;  // re-key under the dst port
                prep.inputs.push_back(std::move(slot));
                // Seed = the wire (the input it lands on, its source) +
                // the upstream entry's content version. Topo order resolved
                // the upstream earlier in this pass, so the version is what
                // this node is about to consume. Versions make downstream
                // hits sound without evicting the cone on every upstream
                // change (#303); a connection-id-only seed served stale
                // entries on paths that forgot to evict (#287 item 9). They
                // also re-key when content changes behind a reused textureId
                // (paint commits, pass-through handles). The input is in
                // it so a wire moved to another input of the node re-runs it.
                inputsHashSeed += conn.toPortId;
                inputsHashSeed += '<';
                inputsHashSeed += conn.fromNodeId;
                inputsHashSeed += '@';
                inputsHashSeed += conn.fromPortId;
                inputsHashSeed += '#';
                inputsHashSeed += std::to_string(LastEntryVersion(conn.fromNodeId));
                inputsHashSeed += '|';
            }
        }

        // Inject external inputs for an exported-input interior node
        // (AGR P5.1.2). It has no inbound connection in the child graph,
        // so the value wired to the parent subgraph node's port is merged
        // here and folded into the inputs hash — so the interior input
        // node re-keys (cache miss) when the external value changes, and
        // cache-hits when it doesn't. The content token is the upstream's
        // textureId / valueJson (the same identity the connection path
        // folds via the entry version).
        if (sgCtx && sgCtx->injected) {
            auto injIt = sgCtx->injected->find(nodeId);
            if (injIt != sgCtx->injected->end()) {
                for (const auto& slot : injIt->second) {
                    prep.inputs.push_back(slot);
                    inputsHashSeed += "inject@";
                    inputsHashSeed += slot.portId;
                    inputsHashSeed += '#';
                    inputsHashSeed += !slot.textureId.empty() ? slot.textureId : !slot.handleId.empty() ? slot.handleId : slot.valueJson;
                    inputsHashSeed += '|';
                }
                // Filter runs fold a per-call epoch so an in-place-mutated input
                // texture (stable id) re-keys; zero for subgraph re-entry.
                if (sgCtx->injectEpoch != 0) {
                    inputsHashSeed += "epoch#";
                    inputsHashSeed += std::to_string(sgCtx->injectEpoch);
                    inputsHashSeed += '|';
                }
            }
        }

        // Build cache key. The scheduler is the source of truth
        // for hashing (executor-agnostic — same key formula for
        // every node-type). Param hash is std::hash<string>{}() of
        // paramsJson; inputs hash is the seed assembled above.
        // Output dimensions come from the per-node override (set
        // by the JS shim) with a playback/default fallback —
        // without this, every node's cache key would use
        // defaultOutputWidth/Height and Image / Resize / playback
        // would all collide.
        std::ostringstream paramsHashOs;
        paramsHashOs << std::hash<std::string>{}(node.paramsJson);
        // A linked Subgraph (#877). Its inside is an input to its output, so
        // the key covers the inside's content at every depth: an edit there
        // re-runs the wrapper whichever path made it (a level change, an
        // agent's graphPath edit, an undo). And its outputs carry its own id
        // (`<id>-out-<inner>`), so its entry can't serve another wrapper of
        // the same content, as an instance and its source are: the other's
        // wires would find no port. Its interior still shares entries by
        // content.
        if (!node.subgraph.empty()) {
            paramsHashOs << "|wrapper@" << nodeId << "|inside#" << InteriorContentHash(node.subgraph);
        }
        // A type with state outside its params (SetOwnStateTypes): the
        // entry is this node's alone, so no other node's content answers
        // for it and an evict by node reaches it.
        if (pipeline_types::IsOwnStateType(node.type)) paramsHashOs << "|node@" << nodeId;
        std::ostringstream inputsHashOs;
        inputsHashOs << std::hash<std::string>{}(inputsHashSeed);
        // Size resolution: from the epoch's immutable capture when
        // running a snapshot slice (so the whole epoch sizes
        // consistently), else live (RunExecutePass). Per-node override
        // wins; otherwise the default tier. No playback branch — size
        // is independent of play state (AGR P5.2).
        // Filter child runs (#455): interiors without an explicit per-node
        // size take the injected frame size, so generators fill the video
        // frame.
        const PipelineOutputSizes::Size frame { sgCtx ? sgCtx->frameW : 0, sgCtx ? sgCtx->frameH : 0 };
        const PipelineOutputSizes::Size* inFrame = sgCtx && sgCtx->hasFrameSize ? &frame : nullptr;
        PipelineOutputSizes::Size resolved;
        double workingScale;
        if (view.snap != nullptr) {
            resolved = _epoch.sizes.Resolve(nodeId, inFrame);
            workingScale = _epoch.sizes.workingScale;
        } else {
            auto lock = LockState();
            resolved = _sizes.Resolve(nodeId, inFrame);
            workingScale = _sizes.workingScale;
        }
        // The Working Size keys every entry (a node sized by something
        // other than its picture still reruns), and Full keys as before.
        if (workingScale != 1.0) paramsHashOs << "|ws=" << workingScale;
        prep.workingScale = workingScale;
        prep.outW = resolved.first;
        prep.outH = resolved.second;
        prep.key = Pipeline::BuildCacheKey(
            node.type, paramsHashOs.str(), inputsHashOs.str(), prep.outW, prep.outH);
        // Collect epoch retain ids: all textureIds in the upstream node cache entries.
        if (_textureRegistry) {
            std::unordered_set<std::string> seen;
            for (const auto& conn : inConns) {
                auto keyIt = _lastKeyByNode.find(conn.fromNodeId);
                if (keyIt == _lastKeyByNode.end()) continue;
                auto entryIt = _cacheIndex.find(keyIt->second);
                if (entryIt == _cacheIndex.end()) continue;
                for (const auto& o : entryIt->second->outputs) {
                    if (!o.textureId.empty() && seen.insert(o.textureId).second) {
                        prep.epochRetainIds.push_back(o.textureId);
                    }
                }
            }
        }
        return prep;
    }

    // One node's worth of the execute pass: dirty check, parked-upstream
    // skip, cache lookup, executor dispatch, parking/result handling.
    // Shared by the synchronous full pass (RunExecutePass, live view)
    // and the budget-bounded epoch slices (ExecuteSlice, snapshot view).
    //
    // Epoch staleness gate (AGR P3): when reading from a snapshot, the
    // node's params may have changed AFTER the snapshot was captured
    // (the mutation also requested an epoch restart). `epochStamp` is
    // the node's dirty stamp at capture; a newer live stamp means this
    // node was re-dirtied mid-epoch — skip it (stays Dirty for the
    // restart epoch) rather than executing stale params and marking it
    // Clean, which would strand the new params unexecuted. The same
    // gate re-checks after the executor returns, because JS executors
    // can reentrantly mutate params.
    void ProcessNode(const NodeId& nodeId, bool requireExecutor,
                     const GraphView& view, uint64_t epochStamp = 0,
                     const SubgraphContext* sgCtx = nullptr) {
        // Self-locking: callers (slice loops) must NOT hold the state
        // mutex across this call — the executor window below fully
        // releases it, which a caller's recursive hold would prevent.
        auto lock = LockState();
        auto stateIt = _nodeStates.find(nodeId);
        const bool isDirty = (stateIt != _nodeStates.end()
                              && stateIt->second == NodeDirtyState::Dirty);
        if (!isDirty) return;

        const bool fromEpoch = (view.snap != nullptr);
        if (fromEpoch && DirtyStampOf(nodeId) != epochStamp) return;

        // Look up the node — skip if it's vanished mid-walk.
        auto nodeOpt = view.GetNode(nodeId);
        if (!nodeOpt.has_value()) return;
        const auto& node = *nodeOpt;

        // Suspend/resume (AGR P2.3a): a node whose DIRECT upstream is
        // parked or dirty can't resolve fresh inputs — leave it dirty;
        // the resume pass picks it up. Its own consumers read the last
        // consistent outputs from cache (entry versions keep that
        // sound), so the board shows stale-but-coherent state while
        // the async executor runs.
        // NOTE: the dirty check is needed for the eval-lane path where
        // an upstream node may be Dirty (returned early mid-epoch) but
        // not Parked — dispatching downstream with stale inputs would
        // produce incorrect results. Inside a pending wave a node may read
        // such an input's last output, when it has not read it yet (#1314),
        // while there is one: a time node's is evicted for each play tick,
        // and without it the node would run as if nothing were wired and
        // store that under a key every such run shares (#1502).
        const auto mustWaitFor = [&](const NodeId& input) {
            return !_waves.MayReadDirtyInput(nodeId, input) || LastEntryVersion(input) == 0;
        };
        bool upstreamParked = false;
        for (const auto& conn : view.InboundConnections(nodeId)) {
            if (_parkedNodes.count(conn.fromNodeId) != 0 && mustWaitFor(conn.fromNodeId)) {
                upstreamParked = true;
                break;
            }
            // Also skip if upstream is Dirty (eval-lane multi-pass).
            auto stIt = _nodeStates.find(conn.fromNodeId);
            if (stIt != _nodeStates.end() && stIt->second == NodeDirtyState::Dirty
                && mustWaitFor(conn.fromNodeId)) {
                upstreamParked = true;
                break;
            }
        }
        if (upstreamParked) return;

        // Paint-session deferral (AGR P3.1): a node being actively painted
        // must not execute mid-stroke.
        if (fromEpoch && _activePaintSessions.count(nodeId)) return;

        auto prep = PrepareDispatch(nodeId, node, view, sgCtx);
        const std::string& key = prep.key;
        // One run in flight for the dragged node: while a gesture is on, a node
        // whose own params moved since its parked run started keeps that run.
        // Superseding it left a node slower than the gap between moves with no
        // result until release: on Windows' 60 Hz test window, 2 of 189 runs
        // showed. It stays dirty; its settle shows and asks for the next run.
        if (!sgCtx) {
            const auto heldIt = _parkedNodes.find(nodeId);
            if (heldIt != _parkedNodes.end() && heldIt->second.key != key && _waves.HoldsRun(nodeId)) {
                if (!heldIt->second.held) g_asyncHeld.fetch_add(1, std::memory_order_relaxed);
                heldIt->second.held = true;
                return;
            }
        }
        if (!sgCtx) _waves.Ran(nodeId);
        std::vector<NodePortOutput>& inputs = prep.inputs;
        const uint32_t outW = prep.outW;
        const uint32_t outH = prep.outH;
        // Fed an error answer (#1402): it keeps its last picture, as behind a throw.
        if (!ErrorOfOutputs(inputs).empty()) {
            _nodeStates[nodeId] = NodeDirtyState::Clean; _nodeErrors.erase(nodeId);
            if (!sgCtx) _waves.Done(nodeId);
            return;
        }

        // Already in flight: same dispatch key → skip (the running
        // executor will deliver). Different key → the in-flight
        // result is stale by definition; drop the park (its arrival
        // is key-checked and discarded) and re-dispatch fresh.
        auto parkedIt = _parkedNodes.find(nodeId);
        if (parkedIt != _parkedNodes.end()) {
            if (parkedIt->second.key == key) return;
            // Superseded: release any retained textures from the old park.
            ReleaseRetains(parkedIt->second.epochRetainIds);
            _parkedNodes.erase(parkedIt);
            g_asyncSuperseded.fetch_add(1, std::memory_order_relaxed);
        }

        // Cache lookup — hit fires NodeCacheHit and skips dispatch.
        // The cache key is content-addressed (nodeType | paramsHash |
        // inputsHash | WxH) — it deliberately doesn't include nodeId
        // so two nodes with identical content share one entry. But
        // GetNodeOutput uses _lastKeyByNode for per-node lookup; if
        // this query node is hitting an entry stored under a
        // DIFFERENT nodeId, _lastKeyByNode[queryNodeId] would be
        // missing and JS-side consumers see empty outputs.
        // Explicit override here ensures the query node also has
        // its _lastKeyByNode entry pointing at the shared key.
        //
        // A linked Subgraph's hit also needs its interior rows to be this
        // key's (#874): a wrapper back on an older entry (an A-B toggle, an
        // undo of a delete) re-runs its interior, mostly cache hits, so the
        // table always holds what the board shows.
        if (CacheHit(key) && InteriorRowsMatch(nodeId, node, key, sgCtx) && pipeline_types::HitServes(node.type, _lastKeyByNode, nodeId, key)) {
            auto cachedOutputs = CacheGetByKey(key);  // touch + outputs for the batch
            _lastKeyByNode[nodeId] = key;
            // A board node showing another node's entry: its eviction must reach it too.
            if (!sgCtx) {
                auto eIt = _cacheIndex.find(key);
                if (eIt != _cacheIndex.end() && eIt->second->nodeId != nodeId) _sharedReaders[key].insert(nodeId);
            }
            if (const std::string error = ErrorOfOutputs(cachedOutputs); !error.empty()) { ShowErrorAnswer(nodeId, error); return; }
            _nodeStates[nodeId] = NodeDirtyState::Clean;
            if (!sgCtx) _waves.Done(nodeId);
            _nodeErrors.erase(nodeId);
            // An interior settle is never delivered (#874): no board level
            // shows an interior node, and a child run outside a pass would
            // leave it queued for whatever level the next flush finds. The
            // interior table is how an interior output is read.
            if (sgCtx) {
                // not delivered
            } else if (_batchSink) {
                _batch.push_back(Pipeline::SettledNode{ nodeId, /*fromCache=*/true, std::move(cachedOutputs) });
            } else {
                EmitNode(PipelineEventKind::NodeCacheHit, nodeId);
            }
            return;
        }

        // Fix D (#438 finding #0): an INTERIOR node (sgCtx set) reached
        // OFF-MAIN on a real cache MISS would dispatch its executor here. A
        // JS executor off-main trampolines to main + parks, and a parked
        // interior can't re-collect its owning wrapper (CompleteAsyncNode
        // keys settles against the ROOT graph) — so the wrapper would cache
        // empty and the downstream shows "No output" until a manual enter/
        // exit. Instead of dispatching, signal the wrapper's re-entry to
        // abandon this off-main walk and re-run on main, where interior
        // executors drain synchronously. This is READ-ONLY: no dispatch, no
        // park, no textures — nothing to clean up. Warm interiors cache-hit
        // above and never reach here, so the off-main steady-state fast lane
        // (a slider drag on a subgraph-bearing doc) keeps zero main hops;
        // only cold interiors (first execute after load) pay one hop. Root
        // nodes (sgCtx == nullptr) still trampoline+park normally.
        if (sgCtx && !OnMainThread()) {
            sgCtx->coldOffMain = true;
            return;
        }

        // Native subgraph re-entry (AGR P5.1.2). A node linked to a child
        // GraphCore runs its interior through this same scheduler (shared
        // cache, shared instance state keyed by bare interior UUID)
        // instead of the JS `executeSubgraph` fallback. Gated by the
        // per-pipeline flag (default off); reached only on a cache MISS
        // of the subgraph node's own key (so unchanged external
        // inputs/params short-circuit above). Falls through to the JS
        // executor when the child graph isn't registered (provider not
        // installed / pre-P5.1.1 path).
        //
        // A Subgraph fed a video on an image slot is lowered as a filter is
        // (#1060): its region runs the inside on each frame, never this pass.
        std::string refusal;
        auto videoInputs = VideoFedInputs(nodeId, node, inputs, view, sgCtx, refusal);
        if (!videoInputs.empty() && !node.subgraph.empty()) {
            if (const std::string path = BoardPathFor(nodeId, sgCtx); !path.empty()) _interiorTable.WriteEmpty(path, key);
        }
        if (videoInputs.empty() && _nativeSubgraphEnabled && !node.subgraph.empty() && _graphRegistry) {
            GraphCore* childCore = _graphRegistry->Get(node.subgraph);
            if (childCore) {
                ExecuteSubgraphReentrantly(nodeId, node, prep, requireExecutor, childCore, sgCtx);
                return;
            }
        }

        // An old wire's video into a node that does not follow: what it takes (B4b).
        if (!refusal.empty()) {
            _nodeStates[nodeId] = NodeDirtyState::Errored; _nodeErrors[nodeId] = refusal; EmitError(nodeId, refusal); return;
        }

        const std::shared_ptr<const ExecutorCallback> executor = _executor;
        if (!executor) {
            if (requireExecutor) {
                // No executor + Execute() called — record as errored.
                SeedErrorForTests(nodeId, "no executor callback set");
                return;
            }
            // ExecuteNowForTests with no executor: just emit the
            // dispatch lifecycle so tests can pin event ordering.
            return;
        }

        // Build the request + dispatch via SafeJSCall (the
        // binding sets up the wrapper that fires the JS executor).
        ExecuteRequest req;
        req.nodeId       = nodeId;
        req.nodeType     = node.type;
        req.paramsJson   = node.paramsJson;
        req.inputs       = std::move(inputs);
        req.outputWidth  = outW;
        req.outputHeight = outH;
        req.workingScale = prep.workingScale;
        req.time         = (sgCtx && sgCtx->hasTimeOverride) ? sgCtx->timeOverride : _time;
        // An overridden-clock run IS a playback evaluation: time-dependent
        // executors gate on isPlaying (a paused time node outputs its static
        // param), and the ClipClock exists precisely to drive them per frame.
        req.isPlaying    = (sgCtx && sgCtx->hasTimeOverride) ? true : _isPlaying;
        req.isFilterInterior = sgCtx && sgCtx->isFilterInterior;
        req.dispatchSeq  = ++_dispatchSeqCounter;
        // #465 K0: fold param-driving inputs (`in-param-<key>` ports) into
        // paramsJson before dispatch — the one seam both executor kinds see.
        MergeParamDrivingInputs(req);
        req.videoInputs = std::move(videoInputs);
        req.videoFed = !req.videoInputs.empty();
        pipeline_types::AddInputSources(req, node.type, [&] { return view.InboundConnections(nodeId); },
            [&](const NodeId& id, std::string& label, std::string& type) { return view.GetNodeLabel(id, label, type); });
        if (req.videoFed) req.graphId = (view.live ? view.live : LiveGraph())->Id();

        _nodeStates[nodeId] = NodeDirtyState::Executing;
        EmitNode(PipelineEventKind::NodeExecuting, nodeId);
        // Epoch texture retain (AGR P3.1): retain all input textureIds for the
        // executor window so a concurrent main-thread eviction can't UAF-free
        // a GPU texture the eval-thread executor is reading.
        const bool doEpochRetain = fromEpoch && _textureRegistry && !prep.epochRetainIds.empty();
        if (doEpochRetain) {
            for (const auto& tid : prep.epochRetainIds) {
                _textureRegistry->RetainTexture(tid);
            }
        }
        // Executor window: unlocked. GPU encode (native executors) and
        // JS dispatch must not block main-thread pipeline calls once
        // slices run on the eval thread. Mutations landing in this
        // window are caught by the stamp re-check below.
        // Park first: an off-main JS executor's settle, posted to main, can
        // land before the relock (#980). Park holds the retains.
        _parkedNodes[nodeId] = ParkInfo{ key, req.dispatchSeq,
            doEpochRetain ? std::move(prep.epochRetainIds) : std::vector<std::string>{}, DirtyStampOf(nodeId) };
        lock.unlock();
        if (const int hold = g_executorHoldMsForTests.load(); hold > 0 && !OnMainThread()
            && g_executorHoldMsForTests.exchange(0) > 0) {
            g_executorHoldsForTests.fetch_add(1);
            std::this_thread::sleep_for(std::chrono::milliseconds(hold));
        }
        auto result = (*executor)(req);
        if (const int delay = g_parkDelayMsForTests.load(); delay > 0 && result.pending && !OnMainThread()) {
            g_parkDelaysForTests.fetch_add(1);
            std::this_thread::sleep_for(std::chrono::milliseconds(delay));
        }
        lock.lock();

        if (result.pending) {
            g_asyncParked.fetch_add(1, std::memory_order_relaxed);
            return;
        }
        if (auto parked = _parkedNodes.find(nodeId);
            parked != _parkedNodes.end() && parked->second.seq == req.dispatchSeq) {
            ReleaseRetains(parked->second.epochRetainIds);
            _parkedNodes.erase(parked);
        }

        // Re-check the staleness gate: the executor (JS) may have
        // reentrantly mutated this node's params. A re-dirtied node
        // must stay Dirty — its just-computed result is stale.
        if (fromEpoch && DirtyStampOf(nodeId) != epochStamp) {
            _nodeStates[nodeId] = NodeDirtyState::Dirty;
            return;
        }

        if (!result.errorMessage.empty()) {
            _nodeStates[nodeId] = NodeDirtyState::Errored;
            _nodeErrors[nodeId] = result.errorMessage;
            EmitError(nodeId, result.errorMessage);
            return;
        }

        InheritTransient(req.inputs, result.outputs);
        const std::string answeredError = ErrorOfOutputs(result.outputs);
        uint64_t totalBytes = 0;
        for (const auto& o : result.outputs) totalBytes += o.byteSize;
        CacheSet(key, nodeId, result.outputs, totalBytes);
        if (!answeredError.empty()) { ShowErrorAnswer(nodeId, answeredError); return; }
        _nodeStates[nodeId] = NodeDirtyState::Clean;
        if (!sgCtx) _waves.Done(nodeId);
        _nodeErrors.erase(nodeId);
        if (sgCtx) {
            // An interior settle is never delivered (#874; see the cache hit).
        } else if (_batchSink) {
            _batch.push_back(Pipeline::SettledNode{ nodeId, /*fromCache=*/false, result.outputs });
        } else {
            EmitNode(PipelineEventKind::NodeExecuted, nodeId);
        }
    }

    // Run a child GraphCore's interior through THIS scheduler with a
    // prepared injected-input map, and collect its exported-output
    // interior nodes (AGR P5.1.2 / #322). Shared by both child-graph
    // entry points: ExecuteSubgraphReentrantly (subgraph nodes, keyed
    // by parent ports) and RunFilterChildGraph (image-layer filters,
    // one image in / one image out). The caller is responsible for
    // building `injected` (keyed by interior NodeId, slot.portId =
    // interior input port) and for OWNING whatever outputs it keeps —
    // collected outputs are BORROWED here (their textureIds reference
    // the interiors' own cache entries, alive until cache eviction);
    // each output's `portId` is set to the bare interior NodeId so the
    // caller can re-key as needed. Lock must be held by the caller
    // (the recursive mutex lets the nested ProcessNode calls self-nest).
    std::vector<NodePortOutput> RunChildGraphInterior(
            GraphCore* childCore,
            std::unordered_map<NodeId, std::vector<NodePortOutput>>& injected,
            bool requireExecutor,
            uint64_t injectEpoch = 0,
            bool* outColdOffMain = nullptr,
            const double* timeOverride = nullptr,
            uint32_t frameW = 0, uint32_t frameH = 0,
            bool isFilterInterior = false,
            const std::string& boardPath = {}) {
        SubgraphContext sgCtx;
        sgCtx.injected = &injected;
        sgCtx.boardPath = boardPath;
        sgCtx.injectEpoch = injectEpoch;
        sgCtx.isFilterInterior = isFilterInterior;
        if (timeOverride) { sgCtx.hasTimeOverride = true; sgCtx.timeOverride = *timeOverride; }
        if (frameW > 0 && frameH > 0) { sgCtx.hasFrameSize = true; sgCtx.frameW = frameW; sgCtx.frameH = frameH; }

        // Retain injected textures across the child run so a mid-run
        // cache eviction (EnforceCaps on an interior CacheSet) can't
        // free an upstream input texture an interior is still reading.
        std::vector<std::string> injectedRetains;
        if (_textureRegistry) {
            for (const auto& kv : injected) {
                for (const auto& s : kv.second) {
                    if (!s.textureId.empty()) {
                        _textureRegistry->RetainTexture(s.textureId);
                        injectedRetains.push_back(s.textureId);
                    }
                }
            }
        }

        // Mark every interior node dirty so the child topo walk
        // re-evaluates it; the content-addressed cache short-circuits
        // whatever's unchanged (per-interior caching — the whole point).
        for (const auto& interiorId : childCore->ListNodeIds()) {
            MarkDirtyState(interiorId);
        }

        // Run the interior through this scheduler (live child view).
        const GraphView childView{ nullptr, childCore };
        for (const auto& interiorId : childCore->TopologicalOrder()) {
            if (_cancelRequested.load()) break;
            ProcessNode(interiorId, requireExecutor, childView, /*epochStamp=*/0, &sgCtx);
        }

        // Fix D (#438 finding #0): a cold interior reached off-main set this;
        // abandon the walk (the caller re-runs the wrapper on main). Release
        // the injected-input retains first, and return no outputs — the
        // collected outputs would be BORROWED (unretained) anyway, so there's
        // nothing else to free.
        if (outColdOffMain) *outColdOffMain = sgCtx.coldOffMain;
        if (sgCtx.coldOffMain) {
            if (_textureRegistry) {
                for (const auto& tid : injectedRetains) _textureRegistry->ReleaseTexture(tid);
            }
            return {};
        }

        // Collect exported-output interior nodes (exported + inbound &&
        // !outbound — the same classification the JS board applies).
        // Outputs are BORROWED (no retain here); the caller retains
        // whatever it keeps. `portId` carries the bare interior id.
        std::vector<NodePortOutput> outputs;
        for (const auto& interiorId : childCore->ListNodeIds()) {
            auto interiorNode = childCore->GetNode(interiorId);
            if (!interiorNode.has_value() || !interiorNode->exported) continue;
            const bool hasIn  = !childCore->ConnectionsToNode(interiorId).empty();
            const bool hasOut = !childCore->ConnectionsFromNode(interiorId).empty();
            if (!(hasIn && !hasOut)) continue;  // not an exported output
            auto schema = childCore->GetNodeTypeSchema(interiorNode->type);
            if (!schema.has_value() || schema->outputs.empty()) continue;
            auto produced = GetNodeOutput(interiorId, schema->outputs.front().id);
            if (!produced.has_value()) continue;
            NodePortOutput out = *produced;
            out.portId = interiorId;  // caller re-keys as needed
            outputs.push_back(std::move(out));
        }

        // Release the injected-input retains — the child run is done.
        if (_textureRegistry) {
            for (const auto& tid : injectedRetains) {
                _textureRegistry->ReleaseTexture(tid);
            }
        }

        return outputs;
    }

    // Re-enter the scheduler on a subgraph node's interior (AGR P5.1.2).
    // Called from ProcessNode on a cache miss when native subgraph
    // execution is enabled. Lock is held by the calling ProcessNode
    // throughout (the subgraph branch returns before the executor
    // window), and the recursive mutex lets the nested ProcessNode
    // calls self-nest. Mirrors the JS `executeSubgraph` contract:
    // seed exported-input interior nodes with the parent's external
    // inputs, run the interior in topo order (each interior node
    // dispatched + cached individually by its bare UUID — instance
    // state resolves against the root pipeline automatically), then
    // collect exported-output interior nodes into the subgraph node's
    // own cache entry.
    //
    // `parentCtx` is set when this Subgraph is itself an interior node: a
    // nested Subgraph runs in its parent's context (#878), so a filter run's
    // time override, frame size, filter flag and per-call epoch reach every
    // depth, not only the first.
    void ExecuteSubgraphReentrantly(const NodeId& subgraphNodeId,
                                    const NodeData& /*subgraphNode*/,
                                    DispatchPrep& prep,
                                    bool requireExecutor,
                                    GraphCore* childCore,
                                    const SubgraphContext* parentCtx = nullptr) {
        // Build the injected-input map. Each parent input slot's port
        // is "<subgraphNodeId>-in-<interiorNodeId>", or "in-<interiorNodeId>"
        // on a region's copy (#1060); route its value to the interior node's
        // first input port (exported primitives are single-port value nodes,
        // so [0] is the exported port).
        std::unordered_map<NodeId, std::vector<NodePortOutput>> injected;
        static const std::string kIn = "in-";
        for (const auto& slot : prep.inputs) {
            const PortId port = ShortPortId(subgraphNodeId, slot.portId);
            if (port.size() <= kIn.size() || port.compare(0, kIn.size(), kIn) != 0) continue;
            const NodeId interiorId = port.substr(kIn.size());
            auto interiorNode = childCore->GetNode(interiorId);
            if (!interiorNode.has_value()) continue;
            auto schema = childCore->GetNodeTypeSchema(interiorNode->type);
            if (!schema.has_value() || schema->inputs.empty()) continue;
            NodePortOutput injectedSlot = slot;
            injectedSlot.portId = schema->inputs.front().id;  // interior input port
            injected[interiorId].push_back(std::move(injectedSlot));
        }

        // Run the interior + collect (borrowed outputs keyed by interior id).
        bool coldOffMain = false;
        const bool inherit = parentCtx != nullptr;
        const std::string boardPath = BoardPathFor(subgraphNodeId, parentCtx);
        auto outputs = RunChildGraphInterior(
            childCore, injected, requireExecutor,
            inherit ? parentCtx->injectEpoch : 0, &coldOffMain,
            (inherit && parentCtx->hasTimeOverride) ? &parentCtx->timeOverride : nullptr,
            (inherit && parentCtx->hasFrameSize) ? parentCtx->frameW : 0,
            (inherit && parentCtx->hasFrameSize) ? parentCtx->frameH : 0,
            inherit && parentCtx->isFilterInterior,
            boardPath);

        // Fix D (#438 finding #0): a cold interior reached off-main. The
        // synchronous re-entry can't complete off-main (interior JS executors
        // trampoline to main + park, and a parked interior's settle can't
        // re-collect the wrapper), so DON'T cache the empty result. Park the
        // wrapper and re-run it on the main thread, where those executors
        // drain synchronously and the collect returns real outputs. Downstream
        // consumers see the wrapper as parked (upstream-parked skip) and stay
        // dirty rather than caching empty, so a single main hop heals the cone.
        // `outputs` is empty on this path (RunChildGraphInterior returned {}
        // and retained nothing) — nothing to release.
        if (coldOffMain) {
            const uint64_t seq = ++_dispatchSeqCounter;
            _parkedNodes[subgraphNodeId] = ParkInfo{ prep.key, seq };
            g_asyncParked.fetch_add(1, std::memory_order_relaxed);
            auto alive = _alive;
            const NodeId capId = subgraphNodeId;
            const std::string capKey = prep.key;
            const bool capReq = requireExecutor;
            MainThreadQueue::Post([this, alive, capId, capKey, seq, capReq] {
                if (!alive->load()) return;
                {
                    auto lock = LockState();
                    auto it = _parkedNodes.find(capId);
                    if (it == _parkedNodes.end() || it->second.seq != seq || it->second.key != capKey) {
                        return;  // superseded by a fresher dispatch — that one owns the hop
                    }
                    _parkedNodes.erase(it);   // unpark so ProcessNode won't treat it as in-flight
                    g_asyncSettled.fetch_add(1, std::memory_order_relaxed);
                    MarkDirtyState(capId);    // ensure the re-run actually dispatches
                }
                GraphCore* graph = LiveGraph();
                if (!graph) return;
                const GraphView liveView{ nullptr, graph };
                ProcessNode(capId, capReq, liveView);   // on main: interiors drain synchronously
                RequestResume();                         // wake downstream consumers
            });
            return;
        }

        // The board's own pass: what every interior node produced, under
        // this wrapper's path, before a later run takes those bare ids.
        if (!boardPath.empty()) WriteInteriorRows(boardPath, prep.key, childCore);

        // A node that failed inside fails its Subgraph (#882): the inside
        // runs under bare ids that no board level shows. A failing pass
        // caches nothing, as a failed node caches nothing, so the next pass
        // runs the inside again; the collected outputs are borrowed, so
        // there is nothing to release.
        const std::string innerError = FirstInteriorError(childCore);
        if (!innerError.empty()) {
            _nodeStates[subgraphNodeId] = NodeDirtyState::Errored;
            _nodeErrors[subgraphNodeId] = innerError;
            EmitError(subgraphNodeId, innerError);
            return;
        }

        // Re-key each to the parent output port "<subgraphNodeId>-out-
        // <interiorId>" and retain its interior-owned texture so the
        // subgraph node's own cache entry holds an independent reference
        // (both the interior entry and the subgraph entry release once
        // on eviction — balanced, no UAF, no leak).
        for (auto& out : outputs) {
            const NodeId interiorId = out.portId;
            out.portId = subgraphNodeId + "-out-" + interiorId;
            if (_textureRegistry && !out.textureId.empty()) {
                _textureRegistry->RetainTexture(out.textureId);
            }
        }

        // Store under the subgraph node's own cache key (which already
        // folds its external inputs + params) and settle it, exactly
        // like a normal executor result.
        InheritTransient(prep.inputs, outputs);
        uint64_t totalBytes = 0;
        for (const auto& o : outputs) totalBytes += o.byteSize;
        CacheSet(prep.key, subgraphNodeId, outputs, totalBytes);
        _nodeStates[subgraphNodeId] = NodeDirtyState::Clean;
        _nodeErrors.erase(subgraphNodeId);
        if (parentCtx) {
            // A nested Subgraph is an interior node: never delivered (#874).
        } else if (_batchSink) {
            _batch.push_back(Pipeline::SettledNode{ subgraphNodeId, /*fromCache=*/false, std::move(outputs) });
        } else {
            EmitNode(PipelineEventKind::NodeExecuted, subgraphNodeId);
        }
    }

    // The first interior node in run order that failed on this run, as
    // "<label>: <message>". A failed nested Subgraph's message already names
    // its node, so it passes up as it is. Every interior node was marked
    // dirty before the run, so an Errored state is this run's.
    std::string FirstInteriorError(GraphCore* childCore) const {
        for (const auto& interiorId : childCore->TopologicalOrder()) {
            auto st = _nodeStates.find(interiorId);
            if (st == _nodeStates.end() || st->second != NodeDirtyState::Errored) continue;
            auto err = _nodeErrors.find(interiorId);
            const std::string message = (err != _nodeErrors.end() && !err->second.empty())
                ? err->second : std::string("failed");
            auto interiorNode = childCore->GetNode(interiorId);
            if (!interiorNode.has_value() || !interiorNode->subgraph.empty() || interiorNode->label.empty()) {
                return message;
            }
            return interiorNode->label + ": " + message;
        }
        return {};
    }

    // Interior table (#874, PipelineInteriorTable.h): what each linked
    // wrapper's inside produced on the board's own pass, by board path.

    // A linked wrapper's board path in this context: its own id on the root
    // board, its parent's path and its id inside a board pass's interior,
    // empty inside a filter, transition or signal run.
    static std::string BoardPathFor(const NodeId& wrapperId, const SubgraphContext* sgCtx) {
        if (!sgCtx) return wrapperId;
        if (sgCtx->boardPath.empty()) return {};
        return sgCtx->boardPath + InteriorTable::kPathSep + wrapperId;
    }

    bool InteriorRowsMatch(const NodeId& nodeId, const NodeData& node,
                           const std::string& key, const SubgraphContext* sgCtx) const {
        if (node.subgraph.empty() || !_nativeSubgraphEnabled || !_graphRegistry) return true;
        if (!_graphRegistry->Get(node.subgraph)) return true;
        const std::string path = BoardPathFor(nodeId, sgCtx);
        return path.empty() || _interiorTable.Matches(path, key);
    }

    // What every interior node of `childCore` has cached, as `path`'s rows.
    void WriteInteriorRows(const std::string& path, const std::string& wrapperKey, GraphCore* childCore) {
        InteriorTable::Outputs outputs;
        for (const auto& interiorId : childCore->ListNodeIds()) {
            auto kIt = _lastKeyByNode.find(interiorId);
            if (kIt == _lastKeyByNode.end()) continue;
            auto eIt = _cacheIndex.find(kIt->second);
            if (eIt == _cacheIndex.end()) continue;
            outputs[interiorId] = eIt->second->outputs;
        }
        _interiorTable.Write(path, wrapperKey, std::move(outputs), *childCore);
    }

    std::optional<NodePortOutput> GetInteriorOutput(const std::vector<NodeId>& path,
                                                    const NodeId& nodeId,
                                                    const PortId& portId) const {
        auto lock = LockState();
        return _interiorTable.Get(path, nodeId, portId);
    }

    Pipeline::InteriorTableStats GetInteriorTableStats() const {
        auto lock = LockState();
        return _interiorTable.Stats();
    }

    // The content of a linked Subgraph's inside, folding in every nested
    // Subgraph's own (#877). Each level's hash is published whole by its
    // GraphCore, so this is safe off-main. Depth-capped against a malformed
    // self-referencing link.
    uint64_t InteriorContentHash(const GraphId& childId, int depth = 0) const {
        constexpr int kMaxNestedDepth = 64;
        if (!_graphRegistry || depth > kMaxNestedDepth) return 0;
        GraphCore* core = _graphRegistry->Get(childId);
        if (!core) return 0;
        uint64_t h = core->ContentHash();
        for (const auto& link : *core->LinkedSubgraphs()) {
            h = h * 0x100000001b3ULL ^ InteriorContentHash(link, depth + 1);
        }
        return h;
    }

    // A child run (filter, transition, signal) evicts what it cached, at every
    // depth: a Subgraph nested in it ran in the same context (#878), so its
    // interior's entries carry that context too and must not answer the next
    // call. Depth-capped against a malformed self-referencing link.
    void EvictChildInteriors(GraphCore* childCore, int depth = 0) {
        constexpr int kMaxNestedDepth = 64;
        if (!childCore || depth > kMaxNestedDepth) return;
        for (const auto& interiorId : childCore->ListNodeIds()) {
            CacheEvictByNode(interiorId);
            if (!_graphRegistry) continue;
            auto interiorNode = childCore->GetNode(interiorId);
            if (interiorNode.has_value() && !interiorNode->subgraph.empty()) {
                EvictChildInteriors(_graphRegistry->Get(interiorNode->subgraph), depth + 1);
            }
        }
    }

    // Run a filter child graph: one image in, one image out (AGR P5.1.x /
    // #322), the native entry for an Image node's per-layer filters. The filter
    // graph is the child GraphCore the shadow already mirrors for the filter's
    // subgraph node (by `childGraphId`).
    //
    // Injects `inputTextureId` into the child's single exported-INPUT
    // interior (exported && no inbound && has outbound), runs the
    // interior through this scheduler, and returns the single exported-
    // OUTPUT interior's texture id. A pure-generator filter (no exported
    // image input) or an empty `inputTextureId` simply injects nothing.
    //
    // Refcount contract: the returned texture is RETAINED once for the
    // JS caller (it owns +1 and releases once via gpu.releaseTexture);
    // the interior's own cache entry keeps its independent creation ref.
    // Returns "" on any failure (no child graph, no output): the JS caller
    // treats "" as a pass-through (the raw input).
    //
    // Lock acquired here: this is called from a JS executor running in
    // ProcessNode's UNLOCKED executor window, so the state mutex is free;
    // the recursive mutex makes the nested ProcessNode calls self-nest.
    std::string RunFilterChildGraph(const std::string& childGraphId,
                                    const std::string& inputTextureId,
                                    uint32_t width, uint32_t height,
                                    const double* timeOverride = nullptr) {
        auto lock = LockState();
        if (!_graphRegistry) return "";
        GraphCore* childCore = _graphRegistry->Get(childGraphId);
        if (!childCore) return "";

        // Build the injected-input map: find the exported-input interior
        // (exported && no inbound && has outbound) and inject the input
        // texture into its first input port. Skipped when there's no
        // input texture or the filter has no exported image input
        // (pure generator).
        std::unordered_map<NodeId, std::vector<NodePortOutput>> injected;
        if (!inputTextureId.empty()) {
            for (const auto& interiorId : childCore->ListNodeIds()) {
                auto interiorNode = childCore->GetNode(interiorId);
                if (!interiorNode.has_value() || !interiorNode->exported) continue;
                const bool hasIn  = !childCore->ConnectionsToNode(interiorId).empty();
                const bool hasOut = !childCore->ConnectionsFromNode(interiorId).empty();
                if (!(!hasIn && hasOut)) continue;  // not an exported input
                auto schema = childCore->GetNodeTypeSchema(interiorNode->type);
                if (!schema.has_value() || schema->inputs.empty()) continue;
                NodePortOutput slot;
                slot.portId    = schema->inputs.front().id;
                slot.textureId = inputTextureId;
                slot.byteSize  = static_cast<uint64_t>(width) * height * 4;
                // Sidecar dims so the interior's ImageHandle carries width/height
                // (the JS output codec reads them from valueJson). WITHOUT this the
                // interior sees a 0x0 input, so any filter that trusts
                // inputHandle.width/height (e.g. Tonemap) runs its GPU shader at
                // 0x0, gets an empty result, and falls back to a FULL-RES CPU pixel
                // loop - ~5s/frame at 1080p, catastrophic in a per-frame video bake
                // (#440). ExecuteSubgraphReentrantly copies the real slot (dims
                // included); this hand-built one has to add them.
                slot.valueJson = "{\"width\":" + std::to_string(width) +
                                 ",\"height\":" + std::to_string(height) + "}";
                injected[interiorId].push_back(std::move(slot));
                break;  // single image input — filter contract
            }
        }

        // Run the interior + collect (borrowed outputs). A fresh epoch each
        // call re-keys the injected input so a paint texture mutated in place
        // (stable id) doesn't return the stale first-run filtered result.
        auto outputs = RunChildGraphInterior(
            childCore, injected, /*requireExecutor=*/true, ++_filterEpoch,
            /*outColdOffMain=*/nullptr, timeOverride, width, height,
            /*isFilterInterior=*/true);

        // Retain the single exported-output texture for the JS caller. Any
        // extra outputs (not expected for a filter) stay borrowed.
        std::string result;
        for (auto& out : outputs) {
            if (out.textureId.empty()) continue;
            if (_textureRegistry) _textureRegistry->RetainTexture(out.textureId);
            result = out.textureId;
            break;
        }

        // Evict the interior's cache entries. The per-call epoch makes every run
        // a fresh key, so without this each filter call would leave a retained
        // output cached until LRU eviction — heavy memory churn during a per-
        // frame stroke. The exported output is already retained above, so this
        // frees the intermediates and drops only the cache's own retain on the
        // result; the caller's retain keeps it alive.
        EvictChildInteriors(childCore);
        return result;
    }

    // Run a transition child graph (#456 / #419 V3b): TWO image inputs
    // + a progress number in, one image out. Unlike RunFilterChildGraph
    // (which scans for the single exported-input interior), the caller
    // names the interior nodes explicitly — `outNodeId` receives the
    // OUTGOING frame, `inNodeId` the INCOMING frame, and `progressNodeId`
    // (optional, "" = none) receives `progress` as a plain-number
    // valueJson, exactly the shape a real numeric connection delivers
    // (ExecuteSubgraphReentrantly injects parent number slots the same
    // way; the exported primitive overrides its param from the input).
    // JS resolves those ids from the subgraph's portSlots manifest, so
    // the binding stays deterministic under ListNodeIds()'s unordered
    // iteration and native never classifies port types.
    //
    // Same refcount + epoch + evict contract as RunFilterChildGraph:
    // returned texture is RETAINED once for the JS caller; "" = failure
    // (caller degrades to the built-in dissolve, which is the lowered
    // pair already on screen).
    std::string RunTransitionChildGraph(const std::string& childGraphId,
                                        const std::string& outTextureId,
                                        const std::string& inTextureId,
                                        const std::string& outNodeId,
                                        const std::string& inNodeId,
                                        const std::string& progressNodeId,
                                        double progress,
                                        uint32_t width, uint32_t height,
                                        const double* timeOverride = nullptr) {
        auto lock = LockState();
        if (!_graphRegistry) return "";
        GraphCore* childCore = _graphRegistry->Get(childGraphId);
        if (!childCore) return "";

        std::unordered_map<NodeId, std::vector<NodePortOutput>> injected;
        auto injectImage = [&](const NodeId& interiorId, const std::string& texId) {
            if (interiorId.empty() || texId.empty()) return;
            auto interiorNode = childCore->GetNode(interiorId);
            if (!interiorNode.has_value()) return;
            auto schema = childCore->GetNodeTypeSchema(interiorNode->type);
            if (!schema.has_value() || schema->inputs.empty()) return;
            NodePortOutput slot;
            slot.portId    = schema->inputs.front().id;
            slot.textureId = texId;
            slot.byteSize  = static_cast<uint64_t>(width) * height * 4;
            // Sidecar dims — same #440 rationale as RunFilterChildGraph.
            slot.valueJson = "{\"width\":" + std::to_string(width) +
                             ",\"height\":" + std::to_string(height) + "}";
            injected[interiorId].push_back(std::move(slot));
        };
        injectImage(outNodeId, outTextureId);
        injectImage(inNodeId, inTextureId);

        if (!progressNodeId.empty()) {
            auto interiorNode = childCore->GetNode(progressNodeId);
            if (interiorNode.has_value()) {
                auto schema = childCore->GetNodeTypeSchema(interiorNode->type);
                if (schema.has_value() && !schema->inputs.empty()) {
                    NodePortOutput slot;
                    slot.portId = schema->inputs.front().id;
                    char num[40];
                    std::snprintf(num, sizeof num, "%.17g", progress);
                    slot.valueJson = num;
                    injected[progressNodeId].push_back(std::move(slot));
                }
            }
        }

        auto outputs = RunChildGraphInterior(
            childCore, injected, /*requireExecutor=*/true, ++_filterEpoch,
            /*outColdOffMain=*/nullptr, timeOverride, width, height,
            /*isFilterInterior=*/true);

        // Retain the single exported-output texture for the JS caller.
        std::string result;
        for (auto& out : outputs) {
            if (out.textureId.empty()) continue;
            if (_textureRegistry) _textureRegistry->RetainTexture(out.textureId);
            result = out.textureId;
            break;
        }

        // Evict interiors — same memory-churn rationale as the filter run.
        EvictChildInteriors(childCore);
        return result;
    }

    // #1060: the inputs JS lowers a follower fed a video on, and `refusal` for
    // a node that does not follow (PipelineRegion.h). None in a filter-style
    // run: there a second video reads as a missing image (P3).
    std::vector<ExecuteRequest::VideoInput> VideoFedInputs(const NodeId& nodeId, const NodeData& node,
                                                           const std::vector<NodePortOutput>& inputs,
                                                           const GraphView& view, const SubgraphContext* sgCtx, std::string& refusal) {
        if (sgCtx && sgCtx->isFilterInterior) return {};
        const GraphCore* level = view.live ? view.live : LiveGraph();
        auto schema = level ? level->GetNodeTypeSchema(node.type) : std::nullopt;
        if (!schema.has_value()) return {};
        const GraphCore* inside = !node.subgraph.empty() && _graphRegistry ? _graphRegistry->Get(node.subgraph) : nullptr;
        return FollowerVideoInputs(nodeId, node.type, inputs, *schema, inside, view.InboundConnections(nodeId), refusal);
    }

    // The filter-run contract on a region's copy: a fresh epoch, the frame
    // size and clock, the output retained for the caller, the rest evicted.
    // With probes, what entered each probed input too, read before the
    // eviction and retained the same way (one entry per probe).
    std::string RunRegion(const std::string& graphId, const std::vector<Pipeline::RegionBinding>& bindings,
                          const NodeId& exitNodeId, const PortId& exitPortId,
                          uint32_t width, uint32_t height, double time,
                          const std::vector<Pipeline::RegionProbe>* probes, std::vector<std::string>* probed) {
        auto lock = LockState();
        if (probes && probed) probed->assign(probes->size(), "");
        GraphCore* source = _graphRegistry && !bindings.empty() ? _graphRegistry->Get(graphId) : nullptr;
        RegionCopies::Copy* copy = source ? _regionCopies.For(*source, bindings, exitNodeId, exitPortId) : nullptr;
        if (!copy) return "";
        auto injected = RegionCopies::Injected(*copy, bindings, [this](const NodeId& n, const PortId& p) { return GetNodeOutput(n, p); });
        RunChildGraphInterior(copy->core.get(), injected, /*requireExecutor=*/true, ++_filterEpoch,
                              /*outColdOffMain=*/nullptr, &time, width, height, /*isFilterInterior=*/true);
        std::string result;
        auto out = GetNodeOutput(RegionCopies::CopyNodeId(exitNodeId), ShortPortId(exitNodeId, exitPortId));
        if (out.has_value() && !out->textureId.empty()) {
            if (_textureRegistry) _textureRegistry->RetainTexture(out->textureId);
            result = out->textureId;
        }
        if (probes && probed) {
            for (size_t i = 0; i < probes->size(); i++) (*probed)[i] = RegionInput(*copy, injected, (*probes)[i]);
        }
        EvictChildInteriors(copy->core.get());
        return result;
    }

    // The texture that entered a region node's input in the run just made,
    // retained: what was injected there (a binding's frame, a side input),
    // else the output of the region node wired into it. "" when none.
    std::string RegionInput(const RegionCopies::Copy& copy,
                            const std::unordered_map<NodeId, std::vector<NodePortOutput>>& injected,
                            const Pipeline::RegionProbe& probe) {
        const NodeId copyId = RegionCopies::CopyNodeId(probe.nodeId);
        const PortId port = ShortPortId(probe.nodeId, probe.portId);
        std::string tex;
        if (auto it = injected.find(copyId); it != injected.end()) {
            for (const auto& in : it->second) {
                if (in.portId == port) { tex = in.textureId; break; }
            }
        }
        if (tex.empty()) {
            for (const auto& cid : copy.core->ConnectionsToNode(copyId)) {
                auto c = copy.core->GetConnection(cid);
                if (!c.has_value() || c->toPortId != port) continue;
                if (auto from = GetNodeOutput(c->fromNodeId, c->fromPortId)) tex = from->textureId;
                break;
            }
        }
        if (!tex.empty() && _textureRegistry) _textureRegistry->RetainTexture(tex);
        return tex;
    }

    std::string RunSignalChildGraph(const std::string& childGraphId,
                                    const std::string& inNodeId,
                                    const std::string& inValueJson,
                                    const std::string& outNodeId,
                                    const double* timeOverride = nullptr) {
        auto lock = LockState();
        if (!_graphRegistry) return "";
        GraphCore* childCore = _graphRegistry->Get(childGraphId);
        if (!childCore) return "";

        // Inject the caller's valueJson on the input interior's first port -
        // the same shape RunTransitionChildGraph uses for its progress number,
        // with no texture beside it.
        std::unordered_map<NodeId, std::vector<NodePortOutput>> injected;
        if (!inNodeId.empty() && !inValueJson.empty()) {
            auto interiorNode = childCore->GetNode(inNodeId);
            if (interiorNode.has_value()) {
                auto schema = childCore->GetNodeTypeSchema(interiorNode->type);
                if (schema.has_value() && !schema->inputs.empty()) {
                    NodePortOutput slot;
                    slot.portId   = schema->inputs.front().id;
                    slot.valueJson = inValueJson;
                    // Explicit: byteSize is a uint32_t LRU estimate and size()
                    // is size_t, which MSVC warns on (C4267) where clang does
                    // not. The two sites above narrow through a cast for the
                    // same reason; a value-only interior's JSON is bytes, not
                    // gigabytes, so the truncation is unreachable either way.
                    slot.byteSize  = static_cast<uint32_t>(inValueJson.size() * 2);
                    injected[inNodeId].push_back(std::move(slot));
                }
            }
        }

        // width/height are meaningless for a value-only interior, but the
        // interior may still contain size-sensitive nodes; 1x1 keeps any such
        // node cheap rather than allocating a default raster.
        auto outputs = RunChildGraphInterior(
            childCore, injected, /*requireExecutor=*/true, ++_filterEpoch,
            /*outColdOffMain=*/nullptr, timeOverride, /*width=*/1, /*height=*/1,
            /*isFilterInterior=*/true);

        // RunChildGraphInterior keys each exported output by the BARE interior
        // node id, so the named output is an exact match. Fall back to the
        // first output carrying a payload, which is what a single-output
        // subgraph gives and what a caller with no manifest can ask for.
        std::string result;
        for (const auto& out : outputs) {
            if (out.valueJson.empty()) continue;
            if (!outNodeId.empty() && out.portId == outNodeId) {
                result = out.valueJson;      // no early return: the eviction below must run
                break;
            }
            if (result.empty()) result = out.valueJson;
        }

        // Evict interiors - same memory-churn rationale as the filter run.
        EvictChildInteriors(childCore);
        return result;
    }

    // The actual scheduler. Called by Execute / ExecuteNowForTests.
    void RunExecutePass(bool requireExecutor) {
        { auto lock = LockState(); _waves.FlushAll(LiveGraph(), *this); }
        _cancelRequested.store(false);
        EmitSimple(PipelineEventKind::ExecutionStarted);

        // No bound graph or no live registry handle — nothing to walk.
        // We still emit ExecutionCompleted so observers see a clean
        // start/end pair.
        GraphCore* graph = LiveGraph();
        if (!graph) {
            EmitSimple(PipelineEventKind::ExecutionCompleted);
            return;
        }

        const auto topo = graph->TopologicalOrder();
        const GraphView liveView{ nullptr, graph };
        for (const auto& nodeId : topo) {
            if (_cancelRequested.load()) break;
            ProcessNode(nodeId, requireExecutor, liveView);  // self-locking
        }
        auto lock = LockState();
        FlushBatch();
        EmitSimple(PipelineEventKind::ExecutionCompleted);
    }
    // Prepare a new epoch slice. Must be called under the state lock from Tick().
    // Returns false if no slice should run.
    bool PrepareEpochSlice() {
        GraphCore* graph = LiveGraph();
        if (!graph) {
            if (_epoch.active) _epoch.active = false;
            EmitSimple(PipelineEventKind::ExecutionStarted);
            EmitSimple(PipelineEventKind::ExecutionCompleted);
            return false;
        }
        if (!_epoch.active) {
            _cancelRequested.store(false);
            _epoch.active = true;
            _epoch.seq++;
            _epoch.snap   = graph->Snapshot();
            _epoch.stamps = _dirtyStamps;
            _epoch.cursor = 0;
            _epoch.sizes  = _sizes;
            EmitSimple(PipelineEventKind::ExecutionStarted);
        } else if (graph->TopologyGeneration() != _epoch.snap.topologyGeneration) {
            _epoch.active = false;
            EmitSimple(PipelineEventKind::ExecutionCompleted);
            return false;
        }
        return true;
    }

    // A slice's kernel batch; DeliverPendingSettles commits it mid-slice (#945).
    void OpenSliceBatch() { if (_textureRegistry) { _textureRegistry->BeginKernelBatch(); t_sliceBatchOpen = true; } }
    void CommitSliceBatch() { t_sliceBatchOpen = false; if (_textureRegistry) _textureRegistry->CommitKernelBatch(); }

    // Runs the slice node loop. Can run on eval thread.
    // Returns true when the epoch finished.
    bool RunSliceBody(double budgetMs) {
        auto lock = LockState();
        // Per-pass command buffer batch (AGR P3.3): group consecutive native
        // GPU kernels into one MTLCommandBuffer, one sync at slice end.
        OpenSliceBatch();
        const GraphView epochView{ &_epoch.snap, nullptr };
        const auto sliceStart = std::chrono::steady_clock::now();
        while (_epoch.cursor < _epoch.snap.topoOrder.size()) {
            if (_cancelRequested.load()) break;
            const NodeId nodeId = _epoch.snap.topoOrder[_epoch.cursor++];
            const auto stampIt = _epoch.stamps.find(nodeId);
            const uint64_t stamp = stampIt == _epoch.stamps.end() ? 0 : stampIt->second;
            lock.unlock();
            ProcessNode(nodeId, /*requireExecutor=*/true, epochView, stamp);
            lock.lock();
            const double elapsedMs =
                std::chrono::duration_cast<std::chrono::microseconds>(
                    std::chrono::steady_clock::now() - sliceStart).count() / 1000.0;
            if (elapsedMs >= budgetMs) break;
        }
        CommitSliceBatch();
        FlushBatch();
        if (_epoch.cursor >= _epoch.snap.topoOrder.size() || _cancelRequested.load()) {
            _epoch.active = false;
            EmitSimple(PipelineEventKind::ExecutionCompleted);
            return true;
        }
        return false;
    }

    // Budgeted epoch slicing (AGR P2.2a)
    //
    // The auto-scheduled pass runs as an EPOCH consumed in budget-
    // bounded slices (the shim drives one slice per timer tick, i.e.
    // per frame), so a heavy chain never blocks the main thread
    // for the whole pass. A topology change mid-epoch aborts it —
    // dirty states persist, the scheduler starts a fresh epoch, and
    // content-keyed cache hits (#303) make the re-walk cheap. The
    // epoch struct {seq, topo snapshot, cursor, generation} is the
    // single-threaded seed of spec C1; the eval thread later moves
    // WHERE slices run, not what they are.
    //
    // Returns true when the epoch finished (completed or aborted).
    bool ExecuteSlice(double budgetMs) {
        auto lock = LockState();
        GraphCore* graph = LiveGraph();
        if (!graph) {
            if (_epoch.active) { _epoch.active = false; }
            EmitSimple(PipelineEventKind::ExecutionStarted);
            EmitSimple(PipelineEventKind::ExecutionCompleted);
            return true;
        }
        if (!_epoch.active) {
            _cancelRequested.store(false);
            _epoch.active   = true;
            _epoch.seq++;
            // Capture the epoch's immutable read surface (AGR P3, spec
            // C1/C2): graph snapshot + per-node dirty stamps. From here
            // on the epoch never reads live GraphCore state — only the
            // restart/abort checks below consult it. NOTE for the eval
            // thread: both the Snapshot() call and the generation check
            // read live GraphCore (main-thread object); epoch capture
            // and the abort check stay main-thread-driven (Tick) when
            // the slice body moves off-thread.
            _epoch.snap     = graph->Snapshot();
            _epoch.stamps   = _dirtyStamps;
            _epoch.cursor   = 0;
            _epoch.sizes  = _sizes;
            EmitSimple(PipelineEventKind::ExecutionStarted);
        } else if (graph->TopologyGeneration() != _epoch.snap.topologyGeneration) {
            // Topology changed mid-epoch — abort; latest wins.
            _epoch.active = false;
            EmitSimple(PipelineEventKind::ExecutionCompleted);
            return true;
        }

        OpenSliceBatch();
        const GraphView epochView{ &_epoch.snap, nullptr };
        const auto sliceStart = std::chrono::steady_clock::now();
        while (_epoch.cursor < _epoch.snap.topoOrder.size()) {
            if (_cancelRequested.load()) break;
            const NodeId nodeId = _epoch.snap.topoOrder[_epoch.cursor++];
            const auto stampIt = _epoch.stamps.find(nodeId);
            const uint64_t stamp = stampIt == _epoch.stamps.end() ? 0 : stampIt->second;
            // ProcessNode self-locks (its executor window must fully
            // release the mutex); drop ours across the call.
            lock.unlock();
            ProcessNode(nodeId, /*requireExecutor=*/true, epochView, stamp);
            lock.lock();
            const double elapsedMs =
                std::chrono::duration_cast<std::chrono::microseconds>(
                    std::chrono::steady_clock::now() - sliceStart).count() / 1000.0;
            if (elapsedMs >= budgetMs) break;
        }
        CommitSliceBatch();

        // One delivery per slice — the per-frame batch (AGR P2.4).
        FlushBatch();

        if (_epoch.cursor >= _epoch.snap.topoOrder.size() || _cancelRequested.load()) {
            _epoch.active = false;
            EmitSimple(PipelineEventKind::ExecutionCompleted);
            return true;
        }
        return false;
    }

    // Abort the active epoch without consuming it (shim calls this when
    // a new scheduled pass supersedes a still-slicing one, and before a
    // manual synchronous execute). Keeps the Started/Completed pairing.
    void AbortEpoch() {
        auto lock = LockState();
        if (!_epoch.active) return;
        _epoch.active = false;
        FlushBatch();  // deliver whatever settled before the abort
        EmitSimple(PipelineEventKind::ExecutionCompleted);
    }

    void SetAutoExecute(bool enabled) { auto lock = LockState(); _config.autoExecute = enabled; }
    void SetDebounceMs(uint32_t ms)   { auto lock = LockState(); _config.debounceMs = ms; }
    void SetNativeExecutorsEnabled(bool enabled) { auto lock = LockState(); _nativeExecutorsEnabled = enabled; }
    bool NativeExecutorsEnabled() const { auto lock = LockState(); return _nativeExecutorsEnabled; }
    void SetNativeSubgraphEnabled(bool enabled) { auto lock = LockState(); _nativeSubgraphEnabled = enabled; }
    bool NativeSubgraphEnabled() const { auto lock = LockState(); return _nativeSubgraphEnabled; }
    void SetTextureRegistry(TextureRegistry* r) { auto lock = LockState(); _textureRegistry = r; _interiorTable.SetTextures(r); }
    void SetNodePaintSessionActive(const NodeId& nodeId, bool active) {
        auto lock = LockState();
        if (nodeId.empty()) return;
        if (active) _activePaintSessions.insert(nodeId);
        else _activePaintSessions.erase(nodeId);
    }
    void SetEvalLane(TaskQueue* lane) { auto lock = LockState(); _evalLane = lane; }

    // Dirty tracking
    //
    // Every transition INTO Dirty bumps the node's dirty stamp — the
    // epoch staleness gate (AGR P3) keys off it. Keep the two writes
    // paired via MarkDirtyState.
    void MarkDirtyState(const NodeId& nodeId) {
        _nodeStates[nodeId] = NodeDirtyState::Dirty;
        _dirtyStamps[nodeId] = ++_dirtyStampCounter;
    }
    uint64_t DirtyStampOf(const NodeId& nodeId) const {
        auto it = _dirtyStamps.find(nodeId);
        return (it == _dirtyStamps.end()) ? 0 : it->second;
    }

    void MarkNodeDirty(const NodeId& nodeId) {
        auto lock = LockState();
        if (nodeId.empty()) return;
        MarkDirtyState(nodeId);
        // Clear any stale error when the user explicitly re-dirties.
        _nodeErrors.erase(nodeId);
        EmitNode(PipelineEventKind::NodeDirty, nodeId);
        // Dirty propagation: every transitive downstream node is also
        // dirty (stale upstream means stale inputs means stale output).
        // Skipped when no graph is bound; the JS layer falls back to
        // marking each affected node explicitly.
        // With a wave in the cone, only its passed part (PipelineWaves, #1314).
        if (GraphCore* graph = LiveGraph()) _waves.Mutated(nodeId, *graph, *this);
    }
    // PipelineWaves::Host
    NodeDirtyState StateOf(const NodeId& id) const override {
        const auto it = _nodeStates.find(id);
        return it == _nodeStates.end() ? NodeDirtyState::Clean : it->second;
    }
    bool IsParked(const NodeId& id) const override { return _parkedNodes.count(id) != 0; }
    void Redirty(const NodeId& id) override { MarkDirtyState(id); _nodeErrors.erase(id); EmitNode(PipelineEventKind::NodeDirty, id); }
    bool RunReady(const NodeId& id) override {
        if (GetNodeState(id) != NodeDirtyState::Dirty) return false;
        ProcessNode(id, /*requireExecutor=*/true, GraphView{ nullptr, LiveGraph() });
        return GetNodeState(id) == NodeDirtyState::Clean;
    }
    void RunReleaseHops(const NodeId& n) { if (GraphCore* g = LiveGraph(); g && OnMainThread()) _waves.ReleaseHops(n, *g, *this); }
    void SetGestureActive(bool on) { _waves.SetGestureActive(on); }
    bool IsGestureActive() const { return _waves.GestureActive(); }
    // Main thread: reads the live graph.
    void CatchUpWaves() { if (_waves.CatchUp(LiveGraph(), *this)) RequestResume(); }
    void MarkAllDirty() {
        auto lock = LockState();
        // Mark every node we know about + every node in the bound
        // graph. The graph-side enumeration is what makes
        // `execute({ force: true })` from the JS shim actually
        // re-execute the full graph; the touched-state side only
        // covers nodes the pipeline has already seen via dirty
        // marks or instance-state writes.
        std::unordered_set<NodeId> ids;
        for (const auto& kv : _nodeStates)    ids.insert(kv.first);
        for (const auto& kv : _instanceState) ids.insert(kv.first);
        if (GraphCore* graph = LiveGraph()) {
            for (const auto& id : graph->ListNodeIds()) {
                ids.insert(id);
            }
        }
        for (const auto& id : ids) {
            MarkDirtyState(id);
            EmitNode(PipelineEventKind::NodeDirty, id);
        }
        _waves.Clear();
    }
    NodeDirtyState GetNodeState(const NodeId& nodeId) const {
        auto lock = LockState();
        auto it = _nodeStates.find(nodeId);
        return (it == _nodeStates.end()) ? NodeDirtyState::Clean : it->second;
    }
    // An answer that is an error (#1402) shows as one, cached or not.
    void ShowErrorAnswer(const NodeId& nodeId, const std::string& error) {
        _nodeStates[nodeId] = NodeDirtyState::Errored; _nodeErrors[nodeId] = error; EmitError(nodeId, error);
    }
    std::string GetNodeError(const NodeId& nodeId) const {
        auto lock = LockState();
        auto it = _nodeErrors.find(nodeId);
        return (it == _nodeErrors.end()) ? std::string{} : it->second;
    }
    // Read off a clean node's current answer, so it can never disagree with it.
    std::vector<std::string> GetNodeWaiting(const NodeId& nodeId) const {
        auto lock = LockState();
        auto st = _nodeStates.find(nodeId);
        if (st != _nodeStates.end() && st->second != NodeDirtyState::Clean) return {};
        auto keyIt = _lastKeyByNode.find(nodeId);
        if (keyIt == _lastKeyByNode.end()) return {};
        auto entryIt = _cacheIndex.find(keyIt->second);
        if (entryIt == _cacheIndex.end()) return {};
        return WaitingOfOutputs(entryIt->second->outputs);
    }

    // Output sizing
    //
    // Per-node overrides + playback/default fallback. Reads happen
    // inside RunExecutePass when building cache keys; writes come
    // from the JS shim as it resolves per-node sizes during
    // setGraph / param updates.
    void SetNodeOutputSize(const NodeId& id, uint32_t w, uint32_t h) { auto lock = LockState(); _sizes.Set(id, w, h); }
    void ClearNodeOutputSize(const NodeId& id) { auto lock = LockState(); _sizes.Clear(id); }
    // A change reruns everything: the scale keys every entry.
    void SetWorkingScale(double scale) {
        bool changed;
        { auto lock = LockState(); changed = _sizes.SetWorkingScale(scale); }
        if (changed) MarkAllDirty();
    }
    double WorkingScale() const { auto lock = LockState(); return _sizes.workingScale; }

    // Output access (P2: read most-recent cached entry per node)
    //
    // Dual-form port-id matching: production connections store
    // prefixed port ids (`<nodeId>-<shortId>`) while executors return
    // short ids (matching node def). The cache stores whatever the
    // executor returned (short); the native scheduler looks up via
    // `conn.fromPortId` (prefixed in production). Try exact match
    // first, then strip a `<nodeId>-` prefix and retry. Mirrors JS
    // PipelineEngine.getNodeInput's dual-form check (PipelineEngine.ts
    // line 890).
    // Monotonic stamp of the node's most-recent cache entry; 0 when
    // the node has no live entry (e.g. upstream output missing). Used
    // by the scheduler when seeding downstream inputs hashes.
    uint64_t LastEntryVersion(const NodeId& nodeId) const {
        auto lock = LockState();
        auto keyIt = _lastKeyByNode.find(nodeId);
        if (keyIt == _lastKeyByNode.end()) return 0;
        auto entryIt = _cacheIndex.find(keyIt->second);
        if (entryIt == _cacheIndex.end()) return 0;
        return entryIt->second->version;
    }

    std::optional<NodePortOutput> GetNodeOutput(const NodeId& nodeId,
                                                 const PortId& portId) const {
        auto lock = LockState();
        auto keyIt = _lastKeyByNode.find(nodeId);
        if (keyIt == _lastKeyByNode.end()) return std::nullopt;
        auto entryIt = _cacheIndex.find(keyIt->second);
        if (entryIt == _cacheIndex.end()) return std::nullopt;
        for (const auto& o : entryIt->second->outputs) {
            if (o.portId == portId) return o;
        }
        const std::string prefix = nodeId + "-";
        if (portId.size() > prefix.size() && portId.compare(0, prefix.size(), prefix) == 0) {
            const std::string stripped = portId.substr(prefix.size());
            for (const auto& o : entryIt->second->outputs) {
                if (o.portId == stripped) return o;
            }
        }
        // A Subgraph keys its outputs `<id>-out-<inner>`; a region's copy
        // (#1060) reads them by the short id.
        const std::string prefixed = prefix + portId;
        for (const auto& o : entryIt->second->outputs) {
            if (o.portId == prefixed) return o;
        }
        return std::nullopt;
    }

    // Instance state
    void SetNodeInstanceState(const NodeId& nodeId,
                              const std::string& key,
                              const std::string& valueJson) {
        auto lock = LockState();
        if (nodeId.empty() || key.empty()) return;
        auto& bucket = _instanceState[nodeId];
        if (valueJson.empty()) {
            bucket.erase(key);
            if (bucket.empty()) _instanceState.erase(nodeId);
        } else {
            bucket[key] = valueJson;
        }
        EmitInstanceStateChanged(nodeId, key);
    }
    std::string GetNodeInstanceState(const NodeId& nodeId,
                                      const std::string& key) const {
        auto lock = LockState();
        auto nIt = _instanceState.find(nodeId);
        if (nIt == _instanceState.end()) return {};
        auto kIt = nIt->second.find(key);
        return (kIt == nIt->second.end()) ? std::string{} : kIt->second;
    }
    std::vector<std::string> GetNodeInstanceStateKeys(const NodeId& nodeId) const {
        auto lock = LockState();
        std::vector<std::string> out;
        auto nIt = _instanceState.find(nodeId);
        if (nIt == _instanceState.end()) return out;
        out.reserve(nIt->second.size());
        for (const auto& kv : nIt->second) out.push_back(kv.first);
        return out;
    }
    void PurgeRemovedInstanceStates() {
        auto lock = LockState();
        _tombstones.clear();
        _tombstoneOrder.clear();
    }

    // Called by P4's node-removed handler (or tests). Moves the
    // node's instance state into the tombstone LRU so an undo-delete
    // can restore it.
    std::vector<NodeId> TombstoneNode(const NodeId& nodeId) {
        auto lock = LockState();
        // A deleted Subgraph's interior rows, at every depth (#874).
        _interiorTable.Drop(nodeId);
        ForgetRemoved(nodeId);
        std::vector<NodeId> dropped;
        auto it = _instanceState.find(nodeId);
        if (it == _instanceState.end()) return dropped;
        // If this id already has a tombstone, release it first.
        auto existing = _tombstones.find(nodeId);
        if (existing != _tombstones.end()) {
            _tombstones.erase(existing);
            _tombstoneOrder.erase(
                std::remove(_tombstoneOrder.begin(), _tombstoneOrder.end(), nodeId),
                _tombstoneOrder.end());
        }
        _tombstones[nodeId] = std::move(it->second);
        _tombstoneOrder.push_back(nodeId);
        _instanceState.erase(it);
        // Enforce LRU cap (oldest first).
        while (_tombstoneOrder.size() > _config.maxRemovedInstanceStates) {
            dropped.push_back(_tombstoneOrder.front());
            _tombstones.erase(dropped.back());
            _tombstoneOrder.erase(_tombstoneOrder.begin());
        }
        EmitNode(PipelineEventKind::NodeRemoved, nodeId);
        return dropped;
    }

    // The input textures a dispatch held for its run (ParkInfo::epochRetainIds).
    void ReleaseRetains(const std::vector<std::string>& textureIds) {
        if (!_textureRegistry) return;
        for (const auto& id : textureIds) _textureRegistry->ReleaseTexture(id);
    }

    // What the scheduler knew of a removed node, its instance state apart. Its
    // last output is history from here on (#1488): under the caps, where an
    // undo of the delete may still hit it. Kept as current it was never
    // evicted, one picture per removed node until the document closed. A run
    // still out finds no park and gives its textures back (CompleteAsyncNode).
    void ForgetRemoved(const NodeId& nodeId) {
        if (auto parked = _parkedNodes.find(nodeId); parked != _parkedNodes.end()) {
            ReleaseRetains(parked->second.epochRetainIds);
            _parkedNodes.erase(parked);
        }
        _nodeStates.erase(nodeId);
        _nodeErrors.erase(nodeId);
        _dirtyStamps.erase(nodeId);
        _waves.Forget(nodeId);
        if (_lastKeyByNode.erase(nodeId) != 0) EnforceCaps();
    }

    // Called by P4's node-added handler (or tests) when a node id
    // matches a tombstone — restore its instance state.
    bool RestoreTombstone(const NodeId& nodeId) {
        auto lock = LockState();
        auto it = _tombstones.find(nodeId);
        if (it == _tombstones.end()) return false;
        _instanceState[nodeId] = std::move(it->second);
        _tombstones.erase(it);
        _tombstoneOrder.erase(
            std::remove(_tombstoneOrder.begin(), _tombstoneOrder.end(), nodeId),
            _tombstoneOrder.end());
        EmitNode(PipelineEventKind::NodeAdded, nodeId);
        return true;
    }
    size_t TombstoneCount() const { auto lock = LockState(); return _tombstoneOrder.size(); }

    // Cache (P2: LRU + GPU refcount events)
    //
    // _cache is the LRU list (front = oldest, back = newest).
    // _cacheIndex maps composite key → list iterator for O(1) access.
    // _nodeIndex maps nodeId → set of keys (for CacheEvictByNode).
    // _lastKeyByNode tracks each node's most-recent execute key so
    // GetNodeOutput can serve UI queries without a content hash.

    void CacheSet(const std::string& key,
                  const NodeId& nodeId,
                  std::vector<NodePortOutput> outputs,
                  uint64_t byteSize) {
        // Executors estimate 4 bytes a pixel; a float output counts its real size.
        if (_textureRegistry) {
            for (const auto& o : outputs) byteSize += _textureRegistry->BytesOverRGBA8(o.textureId);
        }
        auto lock = LockState();
        if (key.empty()) return;
        // Replace if the key was already present.
        auto existing = _cacheIndex.find(key);
        if (existing != _cacheIndex.end()) {
            // Same key, new content: its readers stay on it.
            auto readers = _sharedReaders.extract(key);
            EvictEntryByIt(existing->second);
            if (readers) _sharedReaders.insert(std::move(readers));
        }
        CacheEntry entry;
        entry.key      = key;
        entry.nodeId   = nodeId;
        entry.outputs  = std::move(outputs);
        entry.byteSize = byteSize;
        entry.version  = ++_entryVersionCounter;
        entry.transient = std::any_of(entry.outputs.begin(), entry.outputs.end(),
                                      [](const NodePortOutput& o) { return o.transient; });
        _cache.push_back(std::move(entry));
        auto it = std::prev(_cache.end());
        _cacheIndex[key] = it;
        if (!nodeId.empty()) {
            _nodeIndex[nodeId].insert(key);
            _lastKeyByNode[nodeId] = key;
        }
        _cacheBytes += it->byteSize;
        EnforceCaps();
    }

    bool CacheHas(const std::string& key) const {
        auto lock = LockState();
        return _cacheIndex.find(key) != _cacheIndex.end();
    }

    // What a run may reuse instead of executing: a transient entry is held
    // for its readers but never reused (#936).
    bool CacheHit(const std::string& key) const {
        auto lock = LockState();
        auto it = _cacheIndex.find(key);
        return it != _cacheIndex.end() && !it->second->transient;
    }

    std::vector<NodePortOutput> CacheGetByKey(const std::string& key) {
        auto lock = LockState();
        auto it = _cacheIndex.find(key);
        if (it == _cacheIndex.end()) {
            _cacheMisses++;
            return {};
        }
        _cacheHits++;
        // Touch: move to back of LRU (the iterator stays valid).
        // The reader points itself at the key (the hit path in ProcessNode); the
        // entry's owner keeps its own. A copy with the same params whose
        // unwired run hit the original's unwired entry put the original back
        // on "Missing image input" (js/tests/pipeline-same-params-copy).
        _cache.splice(_cache.end(), _cache, it->second);
        return it->second->outputs;
    }

    bool CacheEvict(const std::string& key) {
        auto lock = LockState();
        auto it = _cacheIndex.find(key);
        if (it == _cacheIndex.end()) return false;
        EvictWithReaders(it->second);
        return true;
    }

    void CacheEvictByNode(const NodeId& nodeId) {
        auto lock = LockState();
        auto nIt = _nodeIndex.find(nodeId);
        if (nIt == _nodeIndex.end()) return;
        // Copy keys — eviction mutates _nodeIndex.
        std::vector<std::string> keys(nIt->second.begin(), nIt->second.end());
        for (const auto& k : keys) {
            auto eIt = _cacheIndex.find(k);
            if (eIt != _cacheIndex.end()) EvictWithReaders(eIt->second);
        }
    }

    void ClearCache() {
        auto lock = LockState();
        _interiorTable.Clear();
        while (!_cache.empty()) {
            EvictEntryByIt(_cache.begin());
        }
        _cacheBytes  = 0;
        _cacheHits   = 0;
        _cacheMisses = 0;
        _lastKeyByNode.clear();
        _sharedReaders.clear();
    }
    void UpdateCacheConfig(uint64_t maxBytes, uint32_t maxEntries) {
        auto lock = LockState();
        _config.maxCacheBytes   = maxBytes;
        _config.maxCacheEntries = maxEntries;
        EnforceCaps();
    }
    Pipeline::CacheStats GetCacheStats() const {
        auto lock = LockState();
        Pipeline::CacheStats s;
        s.entries = static_cast<uint32_t>(_cache.size());
        s.bytes   = _cacheBytes;
        s.hits    = _cacheHits;
        s.misses  = _cacheMisses;
        return s;
    }
    void RetainTexture(const std::string& textureId) {
        auto lock = LockState();
        if (textureId.empty()) return;
        _keepaliveCounts[textureId]++;
    }
    void ReleaseTexture(const std::string& textureId) {
        auto lock = LockState();
        if (textureId.empty()) return;
        auto it = _keepaliveCounts.find(textureId);
        if (it == _keepaliveCounts.end()) return;
        if (--it->second <= 0) _keepaliveCounts.erase(it);
    }
    size_t KeepaliveCountFor(const std::string& textureId) const {
        auto lock = LockState();
        auto it = _keepaliveCounts.find(textureId);
        return (it == _keepaliveCounts.end()) ? 0 : it->second;
    }

    // Playback
    void   SetTime(double t)        { auto lock = LockState(); _time = t; }
    void   SetIsPlaying(bool p)     { auto lock = LockState(); _isPlaying = p; }
    double GetTime() const          { auto lock = LockState(); return _time; }
    bool   IsPlaying() const        { auto lock = LockState(); return _isPlaying; }

    std::vector<std::pair<NodeId, std::string>> GetTimeDrivenValues() const {
        // P1 doesn't compute this — P4 will when the time-node set
        // is bound. Return empty.
        return {};
    }

    // Subscription
    void SetOnChange(Pipeline::OnChangeCallback cb) {
        auto lock = LockState();
        _onChange = std::move(cb);
    }

    // Test hooks
    // Direct seed of a node's outputs — wraps CacheSet with a
    // synthetic per-test key so the existing tests stay self-
    // contained (the production scheduler will build proper cache
    // keys from input + params hashes in P4).
    void SeedOutputForTests(const NodeId& nodeId,
                             std::vector<NodePortOutput> outputs) {
        auto lock = LockState();
        uint64_t totalBytes = 0;
        for (const auto& o : outputs) totalBytes += o.byteSize;
        // Each seed call produces a fresh key so multiple calls per
        // node accumulate as separate cache entries — matching how
        // the scheduler will write each unique-input execute.
        const std::string key = "test|" + nodeId + "|" + std::to_string(++_testSeedCounter);
        CacheSet(key, nodeId, std::move(outputs), totalBytes);
        _nodeStates[nodeId] = NodeDirtyState::Clean;
        EmitNode(PipelineEventKind::NodeExecuted, nodeId);
    }

    // Direct error seed (P4 will set this from executor failures).
    void SeedErrorForTests(const NodeId& nodeId, const std::string& message) {
        auto lock = LockState();
        _nodeErrors[nodeId] = message;
        _nodeStates[nodeId] = NodeDirtyState::Errored;
        EmitError(nodeId, message);
    }

private:
    // Event emission
    //
    // _onChange calls into JS (SafeJSCall in the binding) — legal only
    // on the main thread. From the eval thread, events queue and a
    // single delivery lambda posts to MainThreadQueue (coalesced: one
    // post per burst, drained FIFO in App::Update).
    void Emit(const PipelineEvent& e) {
        if (OnMainThread()) {
            if (_onChange) _onChange(e);
            return;
        }
        bool needsPost = false;
        {
            std::lock_guard<std::mutex> g(_mainEventMutex);
            needsPost = _pendingMainEvents.empty();
            _pendingMainEvents.push_back(e);
        }
        if (needsPost) {
            auto alive = _alive;
            MainThreadQueue::Post([this, alive] {
                if (!alive->load()) return;
                std::vector<PipelineEvent> events;
                {
                    std::lock_guard<std::mutex> g(_mainEventMutex);
                    events.swap(_pendingMainEvents);
                }
                auto lock = LockState();
                for (const auto& ev : events) {
                    if (_onChange) _onChange(ev);
                }
            });
        }
    }
    void EmitSimple(PipelineEventKind k) {
        PipelineEvent e; e.kind = k; Emit(e);
    }
    void EmitNode(PipelineEventKind k, const NodeId& id) {
        PipelineEvent e; e.kind = k; e.nodeId = id; Emit(e);
    }
    // One event per output that holds a texture or a native handle.
    void EmitOutputEvicted(const NodePortOutput& o) {
        if (o.textureId.empty() && o.handleId.empty()) return;
        PipelineEvent e;
        e.kind = PipelineEventKind::OutputEvicted;
        e.textureId = o.textureId;
        e.handleKind = o.handleKind;
        e.handleId = o.handleId;
        Emit(e);
    }
    void EmitInstanceStateChanged(const NodeId& nodeId, const std::string& key) {
        PipelineEvent e;
        e.kind = PipelineEventKind::InstanceStateChanged;
        e.nodeId = nodeId;
        e.stateKey = key;
        Emit(e);
    }
    void EmitError(const NodeId& nodeId, const std::string& message) {
        PipelineEvent e;
        e.kind = PipelineEventKind::NodeErrored;
        e.nodeId = nodeId;
        e.errorMessage = message;
        Emit(e);
    }

    // LRU entry — owned by `_cache` list; `_cacheIndex` holds an
    // iterator for O(1) lookup by composite key.
    struct CacheEntry {
        std::string                 key;
        NodeId                      nodeId;
        std::vector<NodePortOutput> outputs;
        uint64_t                    byteSize = 0;
        // Monotonic content stamp, assigned at CacheSet. Downstream
        // cache keys hash their upstreams' entry versions, so fresh
        // upstream content re-keys the cone while a cache hit (same
        // entry, same version) keeps downstream keys stable. (#303)
        uint64_t                    version  = 0;
        // An output is transient (#936): served, never a hit (CacheHit).
        bool                        transient = false;
    };

    // Drop a specific cache entry (emits OutputEvicted per textureId,
    // updates byte counter, removes from indexes). Caller owns the
    // iterator (e.g. from `_cacheIndex.find()`). Returns the iterator
    // past the erased entry so sweep loops can continue.
    std::list<CacheEntry>::iterator EvictEntryByIt(std::list<CacheEntry>::iterator it) {
        for (const auto& o : it->outputs) EmitOutputEvicted(o);
        _cacheBytes -= std::min<uint64_t>(_cacheBytes, it->byteSize);
        if (!it->nodeId.empty()) {
            auto nIt = _nodeIndex.find(it->nodeId);
            if (nIt != _nodeIndex.end()) {
                nIt->second.erase(it->key);
                if (nIt->second.empty()) _nodeIndex.erase(nIt);
            }
            auto lastIt = _lastKeyByNode.find(it->nodeId);
            if (lastIt != _lastKeyByNode.end() && lastIt->second == it->key) {
                _lastKeyByNode.erase(lastIt);
            }
        }
        _sharedReaders.erase(it->key);
        _cacheIndex.erase(it->key);
        return _cache.erase(it);
    }

    // An explicit eviction also takes the entry from every other board node
    // showing it through a same-content hit, and dirties them as its caller
    // dirties the owner: they run again instead of keeping a key that is
    // gone (js/tests/pipeline-same-params-copy). Cap eviction never reaches
    // here: it skips every key a node still shows.
    void EvictWithReaders(std::list<CacheEntry>::iterator it) {
        const std::string key = it->key;
        std::vector<NodeId> readers;
        if (auto rIt = _sharedReaders.find(key); rIt != _sharedReaders.end()) {
            GraphCore* graph = LiveGraph();
            for (const auto& id : rIt->second) {
                auto last = _lastKeyByNode.find(id);
                if (last == _lastKeyByNode.end() || last->second != key) continue;
                _lastKeyByNode.erase(last);
                if (graph && graph->GetNode(id)) readers.push_back(id);
            }
        }
        EvictEntryByIt(it);
        for (const auto& id : readers) MarkNodeDirty(id);
    }

    // Evict oldest entries until both caps are satisfied — but NEVER a
    // node's most-recent output. Current outputs are displayed state,
    // not reclaimable history: the producing node is Clean, so no pass
    // would re-execute it, and every consumer would read missing inputs
    // ("No output" on the board) until an unrelated mutation re-dirties
    // it. They're also externally retained by JS for display, so
    // evicting them frees no GPU memory anyway. Caps are soft when
    // current outputs alone exceed them; only historical entries (the
    // param-toggle/revert cache, #303) are reclaimable here. Explicit
    // evictions (CacheEvict / CacheEvictByNode — e.g. invalidateTimeNodes)
    // bypass this rule deliberately: their callers pair eviction with
    // markNodeDirty, so the output comes back on the next pass.
    void EnforceCaps() {
        if (_cache.size() <= _config.maxCacheEntries
            && _cacheBytes <= _config.maxCacheBytes) {
            return;
        }
        std::unordered_set<std::string> currentKeys;
        currentKeys.reserve(_lastKeyByNode.size());
        uint64_t pinnedBytes = 0;
        size_t   pinnedCount = 0;
        for (const auto& kv : _lastKeyByNode) {
            if (currentKeys.insert(kv.second).second) {
                auto eIt = _cacheIndex.find(kv.second);
                if (eIt != _cacheIndex.end()) {
                    pinnedBytes += eIt->second->byteSize;
                    pinnedCount++;
                }
            }
        }
        // Caps govern reclaimable HISTORY. Current outputs are displayed
        // state (never evictable here, #303) and are therefore exempt
        // from the cap arithmetic as well — otherwise a document whose
        // current outputs alone exceed the caps would leave a zero
        // history budget, and param-toggle/revert would silently degrade
        // to full re-executions at exactly the document sizes where the
        // cache matters most (caught by the full-sequence bench run,
        // where the 100n suites saturate the entry cap).
        const auto overCaps = [&]() {
            const size_t   historyCount =
                _cache.size() - std::min(_cache.size(), pinnedCount);
            const uint64_t historyBytes =
                _cacheBytes - std::min(_cacheBytes, pinnedBytes);
            return historyCount > _config.maxCacheEntries
                || historyBytes > _config.maxCacheBytes;
        };

        auto it = _cache.begin();
        while (it != _cache.end() && overCaps()) {
            if (currentKeys.count(it->key) != 0) {
                ++it;  // pinned: someone's current output
                continue;
            }
            it = EvictEntryByIt(it);
        }
    }

    PipelineId         _id;
    PipelineConfig     _config;
    // Threading (AGR P3.1) — see LockState() docs above.
    mutable std::recursive_mutex _stateMutex;
    std::thread::id              _mainThreadId;
    std::shared_ptr<std::atomic<bool>> _alive;
    // The eval-lane slice's lifetime pair (#826): cancelled and waited out
    // by the destructor. Shared so the queued task outlives this object.
    CancelToken _sliceCancel = MakeCancelToken();
    std::shared_ptr<std::mutex> _sliceGate = std::make_shared<std::mutex>();
    std::mutex                   _mainEventMutex;   // guards _pendingMainEvents only
    std::vector<PipelineEvent>   _pendingMainEvents;
    std::string        _boundGraphId;
    GraphRegistry*     _graphRegistry = nullptr;  // borrowed (non-owning)
    std::shared_ptr<const ExecutorCallback> _executor;  // null when none (#1115)
    bool               _nativeExecutorsEnabled = true;
    bool               _nativeSubgraphEnabled = true;   // AGR P5.1.3 (#321): native re-entry is the default subgraph path
    TextureRegistry* _textureRegistry = nullptr;
    std::unordered_set<NodeId> _activePaintSessions;
    // Monotonic per-call epoch for RunFilterChildGraph — folded into the
    // injected-input cache key so a filter re-runs on an in-place-mutated
    // input texture (the canvas paints a layer in place; the id is stable).
    uint64_t _filterEpoch = 0;
    RegionCopies _regionCopies;   // RunRegion's (#1060)
    TaskQueue* _evalLane = nullptr;
    std::atomic<bool> _epochInFlight{false};
    Pipeline::OnChangeCallback _onChange;
    std::atomic<bool>  _cancelRequested{false};

    std::unordered_map<NodeId, NodeDirtyState> _nodeStates;
    std::unordered_map<NodeId, std::string>    _nodeErrors;
    Pipeline::BatchSink _batchSink;
    std::vector<Pipeline::SettledNode> _batch;
    std::deque<std::vector<Pipeline::SettledNode>> _undelivered;  // flushed, oldest first

    // Scheduler state (AGR P2.5).
    bool   _hasPending       = false;
    bool   _restartRequested = false;
    bool   _resumePending    = false;   // RequestResume: skips the debounce
    double _pendingSinceMs   = 0.0;
    double _lastRequestMs    = 0.0;
    double _lastPassEndMs    = 0.0;
    Pipeline::SchedulerStats _stats;

    // Budgeted epoch slicing state (AGR P2.2a; snapshot-fed since P3).
    // `snap` is the epoch's immutable read surface; `stamps` is the
    // per-node dirty-stamp ledger at capture time (the staleness gate
    // in ProcessNode compares against it).
    struct EpochState {
        bool                  active = false;
        uint64_t              seq    = 0;
        GraphPipelineSnapshot snap;
        std::unordered_map<NodeId, uint64_t> stamps;
        size_t                cursor = 0;
        // Immutable output-size resolution captured at epoch start
        // (AGR P5.2, spec C1 sizeOverrides). The eval-thread slices
        // size every node from this snapshot, so a mid-epoch JS resize
        // can't tear one frame across two size tiers — the board always
        // shows state from exactly one epoch.
        PipelineOutputSizes sizes;
    };
    EpochState _epoch;

    // Per-node dirty stamps (AGR P3). Bumped every time a node becomes
    // Dirty; an epoch captures the ledger at start, and a settle is
    // dropped when the live stamp moved past the captured one (the
    // node was re-dirtied mid-epoch — latest wins, like the park seq).
    std::unordered_map<NodeId, uint64_t> _dirtyStamps;
    uint64_t _dirtyStampCounter = 0;
    PipelineWaves _waves;  // pipelined waves (#1314)

    // Parked async nodes → dispatch-time cache key + dispatch seq
    // (AGR P2.3a). The seq disambiguates settlements when a node was
    // re-dispatched while an older executor was still in flight.
    // dirtyStamp: the node's at dispatch; a later one means re-dirtied in flight.
    // held: a dispatch on newer params waited for this run (ProcessNode).
    struct ParkInfo { std::string key; uint64_t seq = 0; std::vector<std::string> epochRetainIds; uint64_t dirtyStamp = 0; bool held = false; };
    std::unordered_map<NodeId, ParkInfo>       _parkedNodes;
    uint64_t                                   _dispatchSeqCounter = 0;
    std::unordered_map<NodeId, std::unordered_map<std::string, std::string>> _instanceState;

    // Output cache (P2)
    std::list<CacheEntry>                                          _cache;
    std::unordered_map<std::string, std::list<CacheEntry>::iterator> _cacheIndex;
    std::unordered_map<NodeId, std::unordered_set<std::string>>     _nodeIndex;
    std::unordered_map<NodeId, std::string>                         _lastKeyByNode;
    // Key -> board nodes other than its owner that showed it (a same-content
    // hit). Stale ids are fine: EvictWithReaders checks _lastKeyByNode.
    std::unordered_map<std::string, std::unordered_set<NodeId>>    _sharedReaders;
    InteriorTable                                                   _interiorTable;  // #874, by board path
    uint64_t _testSeedCounter = 0;
    uint64_t _entryVersionCounter = 0;

    // Tombstone LRU — `_tombstoneOrder` is oldest-first, mirroring
    // the JS impl's Map insertion order = LRU.
    std::unordered_map<NodeId, std::unordered_map<std::string, std::string>> _tombstones;
    std::vector<NodeId> _tombstoneOrder;

    // External keepalive set — refcounted texture id → count.
    std::unordered_map<std::string, int> _keepaliveCounts;

    uint64_t _cacheBytes  = 0;
    uint32_t _cacheHits   = 0;
    uint32_t _cacheMisses = 0;

    double _time = 0.0;
    bool   _isPlaying = false;

    // Default output dimensions for nodes without a per-node override
    // (AGR P5.2). Initialized from config, never flipped by
    // playback: play/pause is purely a `req.isPlaying` signal for
    // time nodes, so a toggle never re-keys the cache. An explicit
    // downscale (e.g. draft playback) is expressed through per-node
    // `SetNodeOutputSize` overrides, never an implicit global flip.
    PipelineOutputSizes _sizes;
};

// Pipeline

std::unique_ptr<Pipeline> Pipeline::Create(const PipelineId& id,
                                            const PipelineConfig& config) {
    if (id.empty()) return nullptr;
    return std::unique_ptr<Pipeline>(new Pipeline(id, config));
}

Pipeline::Pipeline(const PipelineId& id, const PipelineConfig& config)
    : _impl(std::make_unique<PipelineImpl>(id, config)) {}

// unique_ptr nulls _impl before ~PipelineImpl runs, and a slice's executor
// reaches the impl through this Pipeline (#1115): stop the slice first.
Pipeline::~Pipeline() { if (_impl) _impl->StopEvalSlice(); }

const PipelineId& Pipeline::Id() const { return _impl->Id(); }

void Pipeline::SetExecutorCallback(ExecutorCallback cb) { _impl->SetExecutorCallback(std::move(cb)); }

void Pipeline::BindGraph(const std::string& g, GraphRegistry* reg) { _impl->BindGraph(g, reg); }
const std::string& Pipeline::BoundGraphId() const { return _impl->BoundGraphId(); }

void Pipeline::Execute() { _impl->Execute(); }
void Pipeline::ExecuteNowForTests() { _impl->ExecuteNowForTests(); }
void Pipeline::Cancel() { _impl->Cancel(); }
bool Pipeline::IsCancelRequested() const { return _impl->IsCancelRequested(); }
bool Pipeline::ExecuteSlice(double budgetMs) { return _impl->ExecuteSlice(budgetMs); }
void Pipeline::SetBatchSink(BatchSink sink) { _impl->SetBatchSink(std::move(sink)); }
void Pipeline::DeliverPendingSettles() { _impl->DeliverPendingSettles(); }
void Pipeline::RequestExecution() { _impl->RequestExecution(); }
void Pipeline::RequestResume() { _impl->RequestResume(); }
void Pipeline::RunReleaseHops(const NodeId& n) { _impl->RunReleaseHops(n); }
void Pipeline::SetGestureActive(bool on) { _impl->SetGestureActive(on); }
bool Pipeline::IsGestureActive() const { return _impl->IsGestureActive(); }
void Pipeline::Tick() { _impl->Tick(); }
bool Pipeline::WantsTick() { return _impl->WantsTick(); }
bool Pipeline::IsEpochInFlight() const { return _impl->IsEpochInFlight(); }
Pipeline::SchedulerStats Pipeline::GetSchedulerStats() const { return _impl->GetSchedulerStats(); }
Pipeline::GlobalCounters Pipeline::GetGlobalCounters() {
    GlobalCounters c;
    c.epochsStarted   = g_epochsStarted.load(std::memory_order_relaxed);
    c.slicesRun       = g_slicesRun.load(std::memory_order_relaxed);
    c.asyncParked     = g_asyncParked.load(std::memory_order_relaxed);
    c.asyncSettled    = g_asyncSettled.load(std::memory_order_relaxed);
    c.asyncSuperseded = g_asyncSuperseded.load(std::memory_order_relaxed);
    c.asyncHeld       = g_asyncHeld.load(std::memory_order_relaxed);
    c.releaseHops     = PipelineWaves::ReleaseHopsSoFar();
    return c;
}
uint64_t Pipeline::SetParkDelayForTests(int ms) {
    g_parkDelayMsForTests.store(ms < 0 ? 0 : ms);
    return g_parkDelaysForTests.load();
}
uint64_t Pipeline::SetExecutorHoldForTests(int ms) { g_executorHoldMsForTests.store(ms < 0 ? 0 : ms); return g_executorHoldsForTests.load(); }
uint64_t Pipeline::ExecutorHoldsForTests() { return g_executorHoldsForTests.load(); }
void Pipeline::AbortEpoch() { _impl->AbortEpoch(); }
void Pipeline::CompleteAsyncNode(const NodeId& n, uint64_t seq, std::vector<NodePortOutput> o) { _impl->CompleteAsyncNode(n, seq, std::move(o)); }
void Pipeline::FailAsyncNode(const NodeId& n, uint64_t seq, const std::string& m) { _impl->FailAsyncNode(n, seq, m); }
void Pipeline::SetAutoExecute(bool e) { _impl->SetAutoExecute(e); }
void Pipeline::SetNativeExecutorsEnabled(bool e) { _impl->SetNativeExecutorsEnabled(e); }
bool Pipeline::NativeExecutorsEnabled() const { return _impl->NativeExecutorsEnabled(); }
void Pipeline::SetNativeSubgraphEnabled(bool e) { _impl->SetNativeSubgraphEnabled(e); }
bool Pipeline::NativeSubgraphEnabled() const { return _impl->NativeSubgraphEnabled(); }
void Pipeline::SetTextureRegistry(TextureRegistry* r) { _impl->SetTextureRegistry(r); }
std::string Pipeline::RunFilterChildGraph(const std::string& childGraphId,
                                          const std::string& inputTextureId,
                                          uint32_t width, uint32_t height,
                                          const double* timeOverride) {
    return _impl->RunFilterChildGraph(childGraphId, inputTextureId, width, height, timeOverride);
}
std::string Pipeline::RunTransitionChildGraph(const std::string& childGraphId,
                                              const std::string& outTextureId,
                                              const std::string& inTextureId,
                                              const std::string& outNodeId,
                                              const std::string& inNodeId,
                                              const std::string& progressNodeId,
                                              double progress,
                                              uint32_t width, uint32_t height,
                                              const double* timeOverride) {
    return _impl->RunTransitionChildGraph(childGraphId, outTextureId, inTextureId,
                                          outNodeId, inNodeId, progressNodeId,
                                          progress, width, height, timeOverride);
}
std::string Pipeline::RunRegion(const std::string& graphId,
                                const std::vector<RegionBinding>& bindings,
                                const NodeId& exitNodeId, const PortId& exitPortId,
                                uint32_t width, uint32_t height, double time) {
    return _impl->RunRegion(graphId, bindings, exitNodeId, exitPortId, width, height, time, nullptr, nullptr);
}
std::string Pipeline::RunRegion(const std::string& graphId,
                                const std::vector<RegionBinding>& bindings,
                                const NodeId& exitNodeId, const PortId& exitPortId,
                                uint32_t width, uint32_t height, double time,
                                const std::vector<RegionProbe>& probes, std::vector<std::string>& probed) {
    return _impl->RunRegion(graphId, bindings, exitNodeId, exitPortId, width, height, time, &probes, &probed);
}
std::string Pipeline::RunSignalChildGraph(const std::string& childGraphId,
                                          const std::string& inNodeId,
                                          const std::string& inValueJson,
                                          const std::string& outNodeId,
                                          const double* timeOverride) {
    return _impl->RunSignalChildGraph(childGraphId, inNodeId, inValueJson, outNodeId, timeOverride);
}
bool Pipeline::IsOnMainThread() const { return _impl->OnMainThread(); }
void Pipeline::SetNodePaintSessionActive(const NodeId& id, bool active) { _impl->SetNodePaintSessionActive(id, active); }
void Pipeline::SetEvalLane(TaskQueue* lane) { _impl->SetEvalLane(lane); }
void Pipeline::SetDebounceMs(uint32_t m) { _impl->SetDebounceMs(m); }

void Pipeline::MarkNodeDirty(const NodeId& id) { _impl->MarkNodeDirty(id); }
void Pipeline::MarkAllDirty() { _impl->MarkAllDirty(); }
NodeDirtyState Pipeline::GetNodeState(const NodeId& id) const { return _impl->GetNodeState(id); }
std::string Pipeline::GetNodeError(const NodeId& id) const { return _impl->GetNodeError(id); }
std::vector<std::string> Pipeline::GetNodeWaiting(const NodeId& id) const { return _impl->GetNodeWaiting(id); }

std::optional<NodePortOutput> Pipeline::GetNodeOutput(const NodeId& n, const PortId& p) const {
    return _impl->GetNodeOutput(n, p);
}

void Pipeline::SetNodeOutputSize(const NodeId& id, uint32_t w, uint32_t h) {
    _impl->SetNodeOutputSize(id, w, h);
}
void Pipeline::ClearNodeOutputSize(const NodeId& id) {
    _impl->ClearNodeOutputSize(id);
}
void Pipeline::SetWorkingScale(double scale) { _impl->SetWorkingScale(scale); }
double Pipeline::WorkingScale() const { return _impl->WorkingScale(); }

void Pipeline::SetNodeInstanceState(const NodeId& n, const std::string& k, const std::string& v) {
    _impl->SetNodeInstanceState(n, k, v);
}
std::string Pipeline::GetNodeInstanceState(const NodeId& n, const std::string& k) const {
    return _impl->GetNodeInstanceState(n, k);
}
std::vector<std::string> Pipeline::GetNodeInstanceStateKeys(const NodeId& n) const {
    return _impl->GetNodeInstanceStateKeys(n);
}
void Pipeline::PurgeRemovedInstanceStates() { _impl->PurgeRemovedInstanceStates(); }
std::vector<NodeId> Pipeline::TombstoneNode(const NodeId& id) { return _impl->TombstoneNode(id); }
bool Pipeline::RestoreTombstone(const NodeId& id) { return _impl->RestoreTombstone(id); }
size_t Pipeline::TombstoneCount() const { return _impl->TombstoneCount(); }

void Pipeline::CacheSet(const std::string& k, const NodeId& n,
                         std::vector<NodePortOutput> outs, uint64_t bytes) {
    _impl->CacheSet(k, n, std::move(outs), bytes);
}
bool Pipeline::CacheHas(const std::string& k) const { return _impl->CacheHas(k); }
std::vector<NodePortOutput> Pipeline::CacheGetByKey(const std::string& k) {
    return _impl->CacheGetByKey(k);
}
bool Pipeline::CacheEvict(const std::string& k) { return _impl->CacheEvict(k); }
void Pipeline::CacheEvictByNode(const NodeId& n) { _impl->CacheEvictByNode(n); }

void Pipeline::ClearCache() { _impl->ClearCache(); }
void Pipeline::UpdateCacheConfig(uint64_t b, uint32_t e) { _impl->UpdateCacheConfig(b, e); }
Pipeline::CacheStats Pipeline::GetCacheStats() const { return _impl->GetCacheStats(); }
std::optional<NodePortOutput> Pipeline::GetInteriorOutput(const std::vector<NodeId>& path, const NodeId& n, const PortId& p) const {
    return _impl->GetInteriorOutput(path, n, p);
}
Pipeline::InteriorTableStats Pipeline::GetInteriorTableStats() const { return _impl->GetInteriorTableStats(); }
void Pipeline::RetainTexture(const std::string& id) { _impl->RetainTexture(id); }
void Pipeline::ReleaseTexture(const std::string& id) { _impl->ReleaseTexture(id); }

void   Pipeline::SetTime(double t)    { _impl->SetTime(t); }
void   Pipeline::SetIsPlaying(bool p) { _impl->SetIsPlaying(p); }
double Pipeline::GetTime() const      { return _impl->GetTime(); }
bool   Pipeline::IsPlaying() const    { return _impl->IsPlaying(); }

std::vector<std::pair<NodeId, std::string>> Pipeline::GetTimeDrivenValues() const {
    return _impl->GetTimeDrivenValues();
}

void Pipeline::SetOnChange(OnChangeCallback cb) { _impl->SetOnChange(std::move(cb)); }

void Pipeline::SeedOutputForTests(const NodeId& id, std::vector<NodePortOutput> outs) {
    _impl->SeedOutputForTests(id, std::move(outs));
}
void Pipeline::SeedErrorForTests(const NodeId& id, const std::string& msg) {
    _impl->SeedErrorForTests(id, msg);
}
size_t Pipeline::KeepaliveCountForTests(const std::string& tid) const {
    return _impl->KeepaliveCountFor(tid);
}

} // namespace magerie
