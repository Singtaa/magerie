#include "pipeline/PipelineWaves.h"

#include "graph/GraphCore.h"

#include <algorithm>
#include <chrono>

namespace magerie {

namespace {

uint64_t SeqOf(const std::unordered_map<NodeId, uint64_t>& m, const NodeId& id) {
    const auto it = m.find(id);
    return it == m.end() ? 0 : it->second;
}

bool Passed(NodeDirtyState s) { return s == NodeDirtyState::Clean || s == NodeDirtyState::Errored; }

// 2 ms and 4 ms landed the same within noise (the #1314 A/B); 2 ms costs less.
constexpr double kReleaseHopBudgetMs = 2.0;
constexpr double kHopWindowMs = 8.0;  // one 120 Hz frame
std::atomic<uint64_t> g_releaseHops{0};

double NowMs() {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

} // namespace

// Before #1314 each value re-dirtied the whole cone and restarted the epoch.
// A JS hop costs a frame, so a wave never got past the first few nodes and
// the board's end changed only after release.
void PipelineWaves::Mutated(const NodeId& root, const GraphCore& graph, Host& host) {
    _mutated[root] = ++_seq;
    const auto cone = graph.DownstreamNodes(root, /*transitive=*/true);
    if (!InFlight(cone, host, /*countDirty=*/true)) {
        for (const auto& d : cone) host.Redirty(d);
        return;
    }
    for (const auto& d : graph.DownstreamNodes(root, /*transitive=*/false)) {
        if (!host.IsParked(d) && Passed(host.StateOf(d))) host.Redirty(d);
        _near.insert(d);
    }
    _roots.insert(root);
    _inWave.insert(cone.begin(), cone.end());
}

bool PipelineWaves::MayReadDirtyInput(const NodeId& node, const NodeId& input) const {
    return _inWave.count(node) != 0 && SeqOf(_done, input) > SeqOf(_ran, node);
}

bool PipelineWaves::MayKeepOlder(const NodeId& node) const {
    return _inWave.count(node) != 0 && SeqOf(_mutated, node) < SeqOf(_ran, node);
}

bool PipelineWaves::HoldsRun(const NodeId& node) const {
    return _gesture.load() && SeqOf(_mutated, node) > SeqOf(_ran, node);
}

// A dirty node counts as in flight even when it cannot run (an errored
// input): its cone stays pending, which costs a scan per settle and nothing
// else, until a mutation, a synchronous pass or Cancel moves it.
bool PipelineWaves::CatchUp(const GraphCore* graph, Host& host) {
    if (_roots.empty()) return false;
    bool dirtied = false;
    for (auto it = _roots.begin(); it != _roots.end();) {
        if (!graph || !graph->GetNode(*it).has_value()) { it = _roots.erase(it); continue; }
        const auto cone = graph->DownstreamNodes(*it, /*transitive=*/true);
        // Behind first, then the gate: a node about to be re-dirtied is in
        // flight for the nodes above it, whichever the cone lists first.
        std::unordered_set<NodeId> behind;
        for (const auto& d : cone) {
            if (!host.IsParked(d) && Passed(host.StateOf(d)) && Behind(*graph, d)) behind.insert(d);
        }
        bool caught = false;
        for (const auto& d : behind) {
            if (_near.count(d) != 0) { host.Redirty(d); caught = true; continue; }
            // A far node starts the next wave with everything below it, so a
            // slice can carry several hops while main is free, as one whole
            // dirty cone does: one node at a time cost a frame per hop.
            const auto below = graph->DownstreamNodes(d, /*transitive=*/true);
            if (InFlight(below, host, /*countDirty=*/true)) continue;
            if (std::any_of(below.begin(), below.end(), [&](const NodeId& b) { return behind.count(b) != 0; })) continue;
            host.Redirty(d);
            for (const auto& b : below) {
                if (!host.IsParked(b) && Passed(host.StateOf(b))) host.Redirty(b);
            }
            caught = true;
        }
        if (caught || InFlight(cone, host, /*countDirty=*/true)) { dirtied |= caught; ++it; continue; }
        for (const auto& d : cone) host.Redirty(d);
        it = _roots.erase(it);
        dirtied = true;
    }
    Recount(graph);
    return dirtied;
}

// The budget is checked before each node, so a settle runs one node at least.
void PipelineWaves::ReleaseHops(const NodeId& settled, const GraphCore& graph, Host& host) {
    if (_gesture.load()) return;
    const double start = NowMs();
    if (start - _hopWindowStartMs >= kHopWindowMs) { _hopWindowStartMs = start; _hopSpentMs = 0; }
    std::vector<NodeId> frontier = graph.DownstreamNodes(settled, /*transitive=*/false);
    std::unordered_set<NodeId> tried;
    for (size_t i = 0; i < frontier.size() && _hopSpentMs < kReleaseHopBudgetMs; ++i) {
        const NodeId id = frontier[i];
        if (!tried.insert(id).second) continue;
        const double t0 = NowMs();
        const bool ran = host.RunReady(id);
        _hopSpentMs += NowMs() - t0;
        if (!ran) continue;
        g_releaseHops.fetch_add(1, std::memory_order_relaxed);
        for (const auto& d : graph.DownstreamNodes(id, /*transitive=*/false)) frontier.push_back(d);
    }
}

uint64_t PipelineWaves::ReleaseHopsSoFar() { return g_releaseHops.load(std::memory_order_relaxed); }

void PipelineWaves::FlushAll(const GraphCore* graph, Host& host) {
    for (const auto& root : _roots) {
        if (!graph || !graph->GetNode(root).has_value()) continue;
        for (const auto& d : graph->DownstreamNodes(root, /*transitive=*/true)) host.Redirty(d);
    }
    Clear();
}

void PipelineWaves::Forget(const NodeId& id) {
    _roots.erase(id);
    _inWave.erase(id);
    _near.erase(id);
    _ran.erase(id);
    _done.erase(id);
    _mutated.erase(id);
}

void PipelineWaves::Clear() {
    _roots.clear();
    _inWave.clear();
    _near.clear();
}

bool PipelineWaves::InFlight(const std::vector<NodeId>& cone, const Host& host, bool countDirty) const {
    for (const auto& d : cone) {
        if (host.IsParked(d)) return true;
        const NodeDirtyState s = host.StateOf(d);
        if (s == NodeDirtyState::Executing || (countDirty && s == NodeDirtyState::Dirty)) return true;
    }
    return false;
}

bool PipelineWaves::Behind(const GraphCore& graph, const NodeId& id) const {
    const uint64_t ran = SeqOf(_ran, id);
    for (const auto& u : graph.UpstreamNodes(id, /*transitive=*/false)) {
        if (SeqOf(_done, u) > ran) return true;
    }
    return false;
}

void PipelineWaves::Recount(const GraphCore* graph) {
    _inWave.clear();
    _near.clear();
    if (!graph) return;
    for (const auto& root : _roots) {
        const auto cone = graph->DownstreamNodes(root, /*transitive=*/true);
        _inWave.insert(cone.begin(), cone.end());
        const auto near = graph->DownstreamNodes(root, /*transitive=*/false);
        _near.insert(near.begin(), near.end());
    }
}

} // namespace magerie
