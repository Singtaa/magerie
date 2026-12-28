#pragma once

// Pipelined waves (#1314). A value lands on a node while a wave is still in
// its downstream cone. The nodes right below it take the value at once, so
// they keep the dragged node's pace; the rest of the cone carries one wave at
// a time, which reaches the board's end. A far node runs again once an input
// it reads has produced since it last ran and nothing below it is in flight.
// Letting every node re-run at once (each JS hop costs main-thread time every
// frame) took frames/s from 114 to 100 on the paint chain. Pipeline.cpp owns
// the node states; this file owns the rule, through PipelineWaves::Host.

#include "pipeline/Pipeline.h"

#include <atomic>
#include <cstdint>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace magerie {

class GraphCore;

class PipelineWaves {
public:
    // The pipeline's node state, as the waves read and write it. Called with
    // the pipeline's state lock held.
    class Host {
    public:
        virtual NodeDirtyState StateOf(const NodeId& id) const = 0;  // Clean when unknown
        virtual bool IsParked(const NodeId& id) const = 0;
        virtual void Redirty(const NodeId& id) = 0;  // into Dirty, error cleared, NodeDirty emitted
        // Without the state lock: runs `id` as a slice would, if it is dirty.
        // True when it ran and is clean now.
        virtual bool RunReady(const NodeId& id) = 0;
    protected:
        ~Host() = default;
    };

    // `root` changed. With no wave in its downstream cone, dirties all of it.
    // With one, dirties only the clean nodes right below it and keeps the
    // cone pending; CatchUp moves the rest.
    void Mutated(const NodeId& root, const GraphCore& graph, Host& host);

    // ProcessNode's input rule: `node` waits on a dirty or running input
    // unless the node is in a pending cone and that input produced since the
    // node last ran (it then reads that output, the input's last).
    bool MayReadDirtyInput(const NodeId& node, const NodeId& input) const;
    // An async result whose inputs moved on while it ran: in a pending cone,
    // and with the node itself unchanged since, it is kept (a newer picture
    // than the one shown) and CatchUp runs the node again on the newer input.
    // Dropping it starved the node behind a neighbour that kept producing.
    bool MayKeepOlder(const NodeId& node) const;
    // A gesture is on and `node`'s own params moved since it last ran: the
    // dragged node. ProcessNode keeps its parked run rather than superseding
    // it, and the settle keeps that run's result although the key moved on;
    // one run in flight, never a queue.
    bool HoldsRun(const NodeId& node) const;
    void Ran(const NodeId& id)  { _ran[id] = ++_seq; }   // its inputs were read
    void Done(const NodeId& id) { _done[id] = ++_seq; }  // it holds a new output

    // Main thread, after a slice and after a settle. Re-dirties each node of
    // a pending cone that ran on an input older than that input's output now:
    // a node right below a root at once, any other, with all below it, once
    // nothing below it is in flight. A cone with nothing left in flight gets one last whole
    // re-dirty, mostly cache hits, so its end holds the final values, and
    // stops pending. True when it dirtied anything.
    bool CatchUp(const GraphCore* graph, Host& host);

    // A synchronous pass or Cancel: every pending cone dirty now.
    void FlushAll(const GraphCore* graph, Host& host);
    void Forget(const NodeId& id);  // the node was removed
    void Clear();                   // every node was dirtied

    // Main thread, after an async settle, without the state lock (#1314):
    // runs the ready nodes below `settled` at once, 2 ms of them per 8 ms,
    // where a slice would take one JS hop per frame. Never while a gesture
    // is on: during a drag those hops took 12% of frames and a fifth of the
    // near node's pace. After release the board's end landed 35 to 80%
    // sooner, with no frame or input later.
    void ReleaseHops(const NodeId& settled, const GraphCore& graph, Host& host);
    // A drag is on (the gesture fast lane, js/src/app/gestureFastLane.ts).
    void SetGestureActive(bool on) { _gesture.store(on); }
    bool GestureActive() const { return _gesture.load(); }
    static uint64_t ReleaseHopsSoFar();  // every pipeline, for tests

private:
    bool InFlight(const std::vector<NodeId>& cone, const Host& host, bool countDirty) const;
    bool Behind(const GraphCore& graph, const NodeId& id) const;
    void Recount(const GraphCore* graph);

    std::unordered_set<NodeId> _roots;    // changed while a wave was in their cone
    std::unordered_set<NodeId> _inWave;   // every node of a pending cone
    std::unordered_set<NodeId> _near;     // right below a pending root
    std::unordered_map<NodeId, uint64_t> _ran, _done, _mutated;
    uint64_t _seq = 0;
    std::atomic<bool> _gesture{false};
    double _hopWindowStartMs = 0, _hopSpentMs = 0;  // main thread only
};

} // namespace magerie
