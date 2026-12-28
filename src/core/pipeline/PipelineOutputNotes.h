#pragma once

// What a node's answer says beside its pixels: the marks an executor puts on
// its port outputs, read by every settle in Pipeline.cpp.
//   - transient (#936): a stand-in for a read that failed for now, kept for
//     the board and never reused, so the next run asks again;
//   - an error output (#1402): `{"error": message}` with no texture, from an
//     executor that returns `{ type: "error", message }` (JS) or ErrorOutput
//     (native) rather than throwing;
//   - a waiting note (#1402): `{"waiting": [ports]}` with no texture, from a
//     node with nothing on an input it needs (js/src/nodes/_waiting.ts,
//     WaitingOutput in ExecutorRegistry.cpp).

#include "pipeline/Pipeline.h"

#include <string>
#include <vector>

namespace magerie {

// An output built from a transient input is transient (#936). Every settle
// calls this before CacheSet. On the board a downstream key folds its
// upstream's entry version, so a retried upstream re-keys it anyway. A
// Subgraph's key covers only its inside's params, so the mark on what it
// collected is how its entry learns that an interior answered "not yet".
void InheritTransient(const std::vector<NodePortOutput>& inputs, std::vector<NodePortOutput>& outputs);

// The message of the first port's error output, empty when none carries one.
// It is an answer, cached as any other (a deterministic failure is not run
// again), and every settle, a cache hit included, shows it as a throw is
// shown: Errored, in the errors list, on the board. A node fed one does not
// run and keeps its last picture, as behind a throw. A transient one is a
// stand-in, kept and retried, so it is not an error here.
std::string ErrorOfOutputs(const std::vector<NodePortOutput>& outputs);

// The input ports the first port's waiting note names, the ones the node
// lacks; empty when none carries one. A quiet note, not an error.
std::vector<std::string> WaitingOfOutputs(const std::vector<NodePortOutput>& outputs);

}  // namespace magerie
