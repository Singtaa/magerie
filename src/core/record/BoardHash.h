#pragma once

// A board's content as hashes a take's checkpoint keeps and a replay checks
// (docs/design/record-mode.md section 4): one per node and one per wire,
// over every graph the registry holds. The same on the Mac and Windows, and
// blind to what a replay cannot make the same:
//
// - a node's params in any key order, numbers to 1e-6;
// - an embedded asset ref ("assets/<id>": a replay's board stores its own
//   copy) by kind, and an absolute path by its file name (the take was made
//   on another disk, or another day);
// - the volatile param keys JS names (determinism/volatile.ts): a bake's
//   time, an export's.
//
// A node's position, size and label are not content (the take's deltas
// check those). Content a node keeps outside its params (a Mesh node's mesh)
// comes in through the hasher its type registers. Main thread only.

#include <cstdint>
#include <functional>
#include <map>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {
class GraphRegistry;
}

namespace magerie::record {

struct VolatileKey {
    std::string key;
    // The param whose object holds it; "" for a key at the params' top level.
    std::string inside;
};

// The keys every hasher skips from now on (JS sets them before a take or a
// replay starts).
void SetVolatileParamKeys(std::vector<VolatileKey> keys);

// A node type whose content lives outside its params gives that content's
// hash by node id ("" while the node has none): the node's entry folds it
// in, so a checkpoint sees an edit its params never show. Its owner registers
// it and clears it (nullptr) before the content goes. One per type.
using ContentHasher = std::function<std::string(const std::string& nodeId)>;
void SetContentHasher(const std::string& nodeType, ContentHasher hasher);

struct BoardEntry {
    uint64_t hash = 0;
    bool wire = false;
    std::string type;   // a node's
    std::string label;  // a node's
};

class BoardHasher {
public:
    // Every node's entry by its id and every wire's by "w:" + its id, into
    // `out` (cleared first). Returns the board's hash: all of them combined.
    uint64_t Hash(GraphRegistry& graphs, std::unordered_map<std::string, BoardEntry>& out);
    // The same entries as Hash, but only the ones that changed since the
    // last Changes (all of them in the first, and any whose hash is 0), as
    // hex by key into `changed`, and the keys gone since into `gone`
    // (sorted). Returns the board's hash. A checkpoint's walk: it keeps the
    // entries between calls, so a board that did not change costs a lookup
    // a node and a wire, and no allocation; a board whose graphs report no
    // change since (content hash and topology generation) costs a lookup a
    // graph.
    uint64_t Changes(GraphRegistry& graphs, std::map<std::string, std::string>& changed, std::vector<std::string>& gone);
    // Changes starts over: the next call lists every entry.
    void ResetChanges();

private:
    struct Cached {
        uint64_t core = 0;  // GraphCore's term for the node: when it holds, so does ours
        uint64_t hash = 0;
    };
    std::unordered_map<std::string, Cached> _cache;
    uint64_t _volatileGeneration = 0;
    // Changes' entries, by node id and by wire id (its key "w:" + the id).
    struct Seen {
        uint64_t core = 0;    // a node's GraphCore term when `params` was read; a wire's quick term
        uint64_t params = 0;  // a node's params hash
        uint64_t current = 0;
        uint64_t emitted = 0;
        uint32_t pass = 0;
        bool listed = false;  // emitted at least once
        bool hasher = false;  // its type has a content hasher (a node's)
        uint64_t hasherGeneration = 0;  // when `hasher` was looked up
    };
    std::unordered_map<std::string, Seen> _nodes, _wires;
    uint32_t _pass = 0;
    uint64_t _changesGeneration = 0;
    // What the last walk saw of each graph: when every graph's content hash
    // and topology generation hold, and no node's content lives outside its
    // params (a mesh), the board is the same and the walk is skipped.
    struct Level {
        std::string id;
        uint64_t content = 0;
        uint64_t topology = 0;
        bool operator==(const Level&) const = default;
    };
    std::vector<Level> _levels, _levelsNow;
    uint64_t _board = 0;
    size_t _outsideContent = 0;  // nodes whose type has a content hasher, at the last walk
    uint64_t _contentGeneration = 0;
    // Each graph's entries in its creation order at the last walk, so the
    // next finds each by position; stale once an entry is erased.
    struct Order {
        std::vector<std::string> nodeIds, wireIds;
        std::vector<Seen*> nodes, wires;
        bool stale = true;
    };
    std::unordered_map<std::string, Order> _orders;
    std::vector<Seen*> _seenNow;
};

// 16 lowercase hex digits, as a take stores a hash.
std::string HashHex(uint64_t h);

}  // namespace magerie::record
