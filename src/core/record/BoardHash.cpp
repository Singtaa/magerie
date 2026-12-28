#include "record/BoardHash.h"

#include "graph/GraphCore.h"
#include "json/Json.h"

#include <algorithm>
#include <cctype>
#include <climits>
#include <cmath>
#include <cstdio>

namespace magerie::record {

namespace {

std::vector<VolatileKey> gVolatile;
std::unordered_map<std::string, ContentHasher> gContent;
uint64_t gVolatileGeneration = 1;
uint64_t gContentGeneration = 1;  // bumped when a content hasher comes or goes

// FNV-1a: the same bytes give the same hash on every platform (std::hash
// does not promise that).
uint64_t Bytes(std::string_view s, uint64_t h = 0xcbf29ce484222325ULL) {
    for (unsigned char c : s) {
        h ^= c;
        h *= 0x100000001b3ULL;
    }
    return h;
}

uint64_t Mix(uint64_t h, uint64_t v) {
    h ^= v + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
    h ^= h >> 30;
    h *= 0xbf58476d1ce4e5b9ULL;
    h ^= h >> 27;
    h *= 0x94d049bb133111ebULL;
    h ^= h >> 31;
    return h;
}

bool IsAbsolute(const std::string& s) {
    return (!s.empty() && s[0] == '/') ||
           (s.size() > 2 && std::isalpha(static_cast<unsigned char>(s[0])) && s[1] == ':' && (s[2] == '/' || s[2] == '\\'));
}

// A graph's id is the process's count ("graph-3"): a replay's differs.
bool IsGraphId(const std::string& s) {
    if (s.rfind("graph-", 0) != 0 || s.size() == 6) return false;
    for (size_t i = 6; i < s.size(); ++i) {
        if (!std::isdigit(static_cast<unsigned char>(s[i]))) return false;
    }
    return true;
}

uint64_t String(const std::string& s) {
    if (s.rfind("assets/", 0) == 0) return Bytes("assets/");
    if (IsGraphId(s)) return Bytes("graph-");
    if (IsAbsolute(s)) {
        const size_t slash = s.find_last_of("/\\");
        return Bytes(std::string_view(s).substr(slash + 1));
    }
    return Bytes(s);
}

bool Skipped(const std::string& key, const std::string& inside) {
    for (const auto& v : gVolatile) {
        if (v.key == key && v.inside == inside) return true;
    }
    return false;
}

// `inside` names the object's own key among the params (its members'
// volatile keys are skipped); "" at the top level; nullptr deeper down.
uint64_t Value(const json::Value& v, const std::string* inside) {
    switch (v.type()) {
        case json::Type::Null: return 0x6e756c6cULL;
        case json::Type::Bool: return v.AsBool() ? 0x74727565ULL : 0x66616c73ULL;
        case json::Type::Number: {
            const double n = v.AsNumber();
            if (!std::isfinite(n)) return Mix(0x6e756dULL, Bytes(std::isnan(n) ? "nan" : n > 0 ? "inf" : "-inf"));
            // To 1e-6, as a take's values and a board's compare.
            const double scaled = std::round(n * 1e6);
            const int64_t q = std::fabs(scaled) < 9.0e18 ? static_cast<int64_t>(scaled) : (n > 0 ? INT64_MAX : INT64_MIN);
            return Mix(0x6e756dULL, static_cast<uint64_t>(q));
        }
        case json::Type::String: return Mix(0x737472ULL, String(v.AsString()));
        case json::Type::Array: {
            uint64_t h = 0x617272ULL;
            for (const auto& e : v.AsArray()) h = Mix(h, Value(e, nullptr));
            return Mix(h, v.AsArray().size());
        }
        case json::Type::Object: {
            // In any key order: each member's term, summed.
            uint64_t sum = 0;
            for (const auto& [key, member] : v.AsObject()) {
                if (inside && Skipped(key, *inside)) continue;
                const bool top = inside && inside->empty();
                sum += Mix(Bytes(key), Value(member, top ? &key : nullptr));
            }
            return Mix(0x6f626aULL, sum);
        }
    }
    return 0;
}

uint64_t Params(const std::string& paramsJson) {
    json::Value v;
    // Params that do not parse: their text, as it is.
    if (!json::Parse(paramsJson, v)) return Bytes(paramsJson);
    static const std::string top;
    return Value(v, &top);
}

uint64_t NodeHash(const NodeData& n) {
    uint64_t h = Mix(0x6e6f6465ULL, Bytes(n.id));
    h = Mix(h, Bytes(n.type));
    h = Mix(h, Params(n.paramsJson));
    h = Mix(h, Bytes(n.portsJson));
    h = Mix(h, n.exported ? 1 : 2);
    return Mix(h, Bytes(n.instanceOf));
}

uint64_t WireTerm(const ConnectionData& c) {
    const std::hash<std::string> h;
    uint64_t t = Mix(0x7465726dULL, h(c.id));
    t = Mix(t, h(c.fromNodeId));
    t = Mix(t, h(c.fromPortId));
    t = Mix(t, h(c.toNodeId));
    return Mix(t, h(c.toPortId));
}

uint64_t WireHash(const ConnectionData& c) {
    uint64_t h = Mix(0x636f6e6eULL, Bytes(c.id));
    h = Mix(h, Bytes(c.fromNodeId));
    h = Mix(h, Bytes(c.fromPortId));
    h = Mix(h, Bytes(c.toNodeId));
    return Mix(h, Bytes(c.toPortId));
}

}  // namespace

void SetContentHasher(const std::string& nodeType, ContentHasher hasher) {
    if (hasher) gContent[nodeType] = std::move(hasher);
    else gContent.erase(nodeType);
    ++gContentGeneration;
}

void SetVolatileParamKeys(std::vector<VolatileKey> keys) {
    gVolatile = std::move(keys);
    ++gVolatileGeneration;
}

uint64_t BoardHasher::Hash(GraphRegistry& graphs, std::unordered_map<std::string, BoardEntry>& out) {
    out.clear();
    if (_volatileGeneration != gVolatileGeneration) {
        _cache.clear();
        _volatileGeneration = gVolatileGeneration;
    }
    uint64_t board = 0;
    std::unordered_map<std::string, Cached> kept;
    kept.reserve(_cache.size());
    graphs.ForEach([&](GraphCore& g) {
        g.ForEachNode([&](const NodeData& n, uint64_t core) {
            // Parsing a node's params is the cost: only when GraphCore's own
            // term for it moved since the last walk.
            auto it = _cache.find(n.id);
            const uint64_t params = it != _cache.end() && it->second.core == core ? it->second.hash : NodeHash(n);
            kept[n.id] = Cached{core, params};
            // Content outside the params moves without GraphCore's term: never cached.
            uint64_t h = params;
            if (auto c = gContent.find(n.type); c != gContent.end()) {
                const std::string content = c->second(n.id);
                if (!content.empty()) h = Mix(h, Mix(0x636f6e74ULL, Bytes(content)));
            }
            out[n.id] = BoardEntry{h, false, n.type, n.label};
            board ^= h;
        });
        g.ForEachConnection([&](const ConnectionData& c) {
            const uint64_t h = WireHash(c);
            out["w:" + c.id] = BoardEntry{h, true, {}, {}};
            board ^= h;
        });
    });
    _cache = std::move(kept);
    return board;
}

void BoardHasher::ResetChanges() {
    _nodes.clear();
    _wires.clear();
    _pass = 0;
    _levels.clear();
    _orders.clear();
    _board = 0;
    _outsideContent = 0;
}

uint64_t BoardHasher::Changes(GraphRegistry& graphs, std::map<std::string, std::string>& changed, std::vector<std::string>& gone) {
    if (_changesGeneration != gVolatileGeneration) {
        // Other volatile keys: every node's params hash again.
        for (auto& [id, e] : _nodes) e.core = 0, e.params = 0;
        _changesGeneration = gVolatileGeneration;
        _levels.clear();
    }
    if (_contentGeneration != gContentGeneration) {
        // A content hasher came or went: each node looks its type up again.
        for (auto& [id, e] : _nodes) e.hasherGeneration = 0;
        _contentGeneration = gContentGeneration;
        _levels.clear();
    }
    _levelsNow.clear();
    graphs.ForEach([&](GraphCore& g) { _levelsNow.push_back(Level{g.Id(), g.ContentHash(), g.TopologyGeneration()}); });
    if (_pass > 0 && _outsideContent == 0 && _levelsNow == _levels) {
        // Nothing moved: an entry whose hash is 0 is listed each time, as a walk would.
        for (const auto& [id, e] : _nodes) if (e.current == 0) changed[id] = HashHex(0);
        for (const auto& [id, e] : _wires) if (e.current == 0) changed["w:" + id] = HashHex(0);
        return _board;
    }
    std::swap(_levels, _levelsNow);
    const uint32_t pass = ++_pass;
    uint64_t board = 0;
    size_t outside = 0;
    size_t nodesSeen = 0, wiresSeen = 0;
    graphs.ForEach([&](GraphCore& g) {
        // Each graph's entries in its creation order, from the last walk: an
        // entry found where it was costs a compare, not a lookup.
        Order& order = _orders[g.Id()];
        const bool ordered = !order.stale;
        bool same = ordered;
        size_t i = 0;
        _seenNow.clear();
        g.ForEachNode([&](const NodeData& n, uint64_t core) {
            Seen* found = same && i < order.nodeIds.size() && order.nodeIds[i] == n.id ? order.nodes[i] : nullptr;
            if (!found) {
                same = false;
                found = &_nodes[n.id];
            }
            ++i;
            Seen& e = *found;
            _seenNow.push_back(found);
            // Parsing a node's params is the cost: only when GraphCore's own
            // term for it moved since the last walk.
            if (e.core != core || (e.params == 0 && e.core == 0)) {
                e.params = NodeHash(n);
                e.core = core;
                e.hasherGeneration = 0;  // the type is in the term: it may have changed
            }
            // Whether its type has a content hasher, kept with the term.
            if (e.hasherGeneration != gContentGeneration) {
                e.hasher = gContent.count(n.type) != 0;
                e.hasherGeneration = gContentGeneration;
            }
            // Content outside the params moves without GraphCore's term: never cached.
            uint64_t h = e.params;
            if (e.hasher) {
                ++outside;
                if (auto c = gContent.find(n.type); c != gContent.end()) {
                    const std::string content = c->second(n.id);
                    if (!content.empty()) h = Mix(h, Mix(0x636f6e74ULL, Bytes(content)));
                }
            }
            e.current = h;
            if (e.pass != pass) ++nodesSeen;
            e.pass = pass;
            if (!e.listed || e.current != e.emitted || e.current == 0) {
                changed[n.id] = HashHex(e.current);
                e.emitted = e.current;
                e.listed = true;
            }
            board ^= h;
        });
        if (!same || i != order.nodeIds.size()) {
            order.nodeIds.clear();
            g.ForEachNode([&](const NodeData& n, uint64_t) { order.nodeIds.push_back(n.id); });
        }
        order.nodes = _seenNow;
        bool sameWires = ordered;
        size_t j = 0;
        _seenNow.clear();
        g.ForEachConnection([&](const ConnectionData& c) {
            Seen* found = sameWires && j < order.wireIds.size() && order.wireIds[j] == c.id ? order.wires[j] : nullptr;
            if (!found) {
                sameWires = false;
                found = &_wires[c.id];
            }
            ++j;
            _seenNow.push_back(found);
            Seen& e = *found;
            // The stored hash (FNV, the same on every platform) again only
            // when a quick term of the wire's id and ends moved, as a node's
            // params hash waits on GraphCore's term.
            const uint64_t term = WireTerm(c);
            if (e.core != term || (e.core == 0 && e.current == 0)) {
                e.current = WireHash(c);
                e.core = term;
            }
            if (e.pass != pass) ++wiresSeen;
            e.pass = pass;
            if (!e.listed || e.current != e.emitted || e.current == 0) {
                changed["w:" + c.id] = HashHex(e.current);
                e.emitted = e.current;
                e.listed = true;
            }
            board ^= e.current;
        });
        if (!sameWires || j != order.wireIds.size()) {
            order.wireIds.clear();
            g.ForEachConnection([&](const ConnectionData& c) { order.wireIds.push_back(c.id); });
        }
        order.wires = _seenNow;
        order.stale = false;
    });

    bool erased = false;
    auto settle = [&](std::unordered_map<std::string, Seen>& entries, const char* prefix) {
        for (auto it = entries.begin(); it != entries.end();) {
            Seen& e = it->second;
            if (e.pass != pass) {
                if (e.listed) gone.push_back(prefix + it->first);
                it = entries.erase(it);
                erased = true;
                continue;
            }
            ++it;
        }
    };
    // Each entry the walk found is listed already; an entry it did not is
    // gone, and only then are the entries walked for it.
    if (nodesSeen != _nodes.size()) settle(_nodes, "");
    if (wiresSeen != _wires.size()) settle(_wires, "w:");
    std::sort(gone.begin(), gone.end());
    // An entry erased may sit in an order: each is rebuilt next walk. A
    // graph gone keeps no order.
    if (erased || _orders.size() != _levels.size()) {
        for (auto it = _orders.begin(); it != _orders.end();) {
            const bool live = std::any_of(_levels.begin(), _levels.end(), [&](const Level& l) { return l.id == it->first; });
            if (!live) { it = _orders.erase(it); continue; }
            if (erased) it->second.stale = true;
            ++it;
        }
    }
    _outsideContent = outside;
    _board = board;

    return board;
}

std::string HashHex(uint64_t h) {
    char buf[17];
    std::snprintf(buf, sizeof buf, "%016llx", static_cast<unsigned long long>(h));
    return buf;
}

}  // namespace magerie::record
