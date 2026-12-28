#include "mesh/bind/BindInternal.h"

#include <algorithm>
#include <chrono>
#include <cstdio>

namespace magerie::mesh::bind::detail {

std::vector<Bone> MakeBones(const Skeleton& s, const std::vector<uint8_t>& allowed) {
    const uint32_t n = s.JointCount();
    auto deforms = [&](uint32_t j) { return allowed.empty() || allowed[j] != 0; };
    std::vector<std::vector<uint32_t>> children(n);
    for (uint32_t j = 0; j < n; ++j) {
        if (s.parent[j] >= 0) children[static_cast<uint32_t>(s.parent[j])].push_back(j);
    }
    std::vector<Bone> bones;
    for (uint32_t j = 0; j < n; ++j) {
        if (!deforms(j)) continue;
        bool any = false;
        for (uint32_t c : children[j]) {
            if (!deforms(c)) continue;
            bones.push_back({static_cast<uint16_t>(j), JointAt(s, j), JointAt(s, c)});
            any = true;
        }
        if (!any) bones.push_back({static_cast<uint16_t>(j), JointAt(s, j), JointAt(s, j)});
    }
    return bones;
}

double SegmentDistance(V3 p, V3 a, V3 b) {
    const V3 ab = b - a;
    const double len2 = Dot(ab, ab);
    double t = len2 > 0 ? Dot(p - a, ab) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Len(p - (a + ab * t));
}

void WriteRow(std::vector<std::pair<uint16_t, double>>& pairs, uint32_t maxInfluences, double minWeight,
              Weights& out, uint32_t vertex) {
    std::sort(pairs.begin(), pairs.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
    size_t n = 0;
    for (size_t i = 0; i < pairs.size(); ++i) {
        if (n && pairs[n - 1].first == pairs[i].first) pairs[n - 1].second += pairs[i].second;
        else pairs[n++] = pairs[i];
    }
    pairs.resize(n);
    pairs.erase(std::remove_if(pairs.begin(), pairs.end(), [](const auto& p) { return !(p.second > 0); }),
                pairs.end());
    std::sort(pairs.begin(), pairs.end(), [](const auto& a, const auto& b) {
        return a.second != b.second ? a.second > b.second : a.first < b.first;
    });
    const size_t keep = std::min<size_t>(pairs.size(), std::max<uint32_t>(1, std::min<uint32_t>(4, maxInfluences)));
    pairs.resize(keep);
    for (int pass = 0; pass < 2; ++pass) {
        double sum = 0;
        for (const auto& p : pairs) sum += p.second;
        if (sum > 0) {
            for (auto& p : pairs) p.second /= sum;
        }
        if (pass == 0) {
            size_t k = 1;
            while (k < pairs.size() && pairs[k].second >= minWeight) ++k;
            pairs.resize(std::min(pairs.size(), k));
        }
    }
    for (uint32_t k = 0; k < 4; ++k) {
        out.joint[vertex * 4 + k] = k < pairs.size() ? pairs[k].first : uint16_t{0};
        out.weight[vertex * 4 + k] = k < pairs.size() ? static_cast<float>(pairs[k].second) : 0.0f;
    }
}

void AppendRow(const Weights& w, uint32_t v, double scale, std::vector<std::pair<uint16_t, double>>& out) {
    for (uint32_t k = 0; k < 4; ++k) {
        const float x = w.weight[v * 4 + k];
        if (x > 0) out.emplace_back(w.joint[v * 4 + k], x * scale);
    }
}

void ResizeWeights(Weights& w, uint32_t vertices) {
    w.joint.resize(static_cast<size_t>(vertices) * 4, 0);
    w.weight.resize(static_cast<size_t>(vertices) * 4, 0.0f);
}

std::string CheckMesh(const Mesh& m) {
    if (m.positions.size() % 3) return "positions must be 3 numbers a vertex";
    if (m.triangles.size() % 3) return "triangles must be 3 indices each";
    if (m.positions.empty()) return "the mesh has no vertices";
    for (float f : m.positions) {
        if (!std::isfinite(f)) return "a vertex position is not a finite number";
    }
    const uint32_t nv = m.VertexCount();
    for (uint32_t i : m.triangles) {
        if (i >= nv) return "a triangle names vertex " + std::to_string(i) + " of " + std::to_string(nv);
    }
    return {};
}

std::string CheckSkeleton(const Skeleton& s) {
    if (s.parent.empty()) return "the skeleton has no joints";
    if (s.parent.size() > 65535) return "a skeleton holds at most 65535 joints";
    if (s.at.size() != s.parent.size() * 3) return "the skeleton needs 3 numbers a joint";
    for (float f : s.at) {
        if (!std::isfinite(f)) return "a joint position is not a finite number";
    }
    for (uint32_t j = 0; j < s.JointCount(); ++j) {
        if (s.parent[j] >= static_cast<int32_t>(j) || s.parent[j] < -1) {
            return "joint " + std::to_string(j) + "'s parent must be an earlier joint or -1";
        }
    }
    return {};
}

Adjacency MakeAdjacency(const Mesh& m) {
    const uint32_t nv = m.VertexCount();
    std::vector<std::pair<uint32_t, uint32_t>> e;
    e.reserve(m.triangles.size() * 2);
    for (size_t t = 0; t + 2 < m.triangles.size(); t += 3) {
        for (int k = 0; k < 3; ++k) {
            const uint32_t a = m.triangles[t + k], b = m.triangles[t + (k + 1) % 3];
            if (a == b) continue;
            e.emplace_back(a, b);
            e.emplace_back(b, a);
        }
    }
    std::sort(e.begin(), e.end());
    e.erase(std::unique(e.begin(), e.end()), e.end());
    Adjacency adj;
    adj.start.assign(nv + 1, 0);
    for (const auto& p : e) ++adj.start[p.first + 1];
    for (uint32_t v = 0; v < nv; ++v) adj.start[v + 1] += adj.start[v];
    adj.next.resize(e.size());
    for (size_t i = 0; i < e.size(); ++i) adj.next[i] = e[i].second;  // already grouped and sorted
    return adj;
}

std::vector<V3> VertexNormals(const Mesh& m) {
    std::vector<V3> n(m.VertexCount());
    for (size_t t = 0; t + 2 < m.triangles.size(); t += 3) {
        const uint32_t a = m.triangles[t], b = m.triangles[t + 1], c = m.triangles[t + 2];
        const V3 f = Cross(Pos(m, b) - Pos(m, a), Pos(m, c) - Pos(m, a));
        n[a] = n[a] + f;
        n[b] = n[b] + f;
        n[c] = n[c] + f;
    }
    for (V3& v : n) {
        const double l = Len(v);
        v = l > 0 ? v * (1.0 / l) : V3{};
    }
    return n;
}

void Bounds(const Mesh& m, V3& lo, V3& hi) {
    lo = hi = Pos(m, 0);
    for (uint32_t v = 1; v < m.VertexCount(); ++v) {
        const V3 p = Pos(m, v);
        lo = {std::min(lo.x, p.x), std::min(lo.y, p.y), std::min(lo.z, p.z)};
        hi = {std::max(hi.x, p.x), std::max(hi.y, p.y), std::max(hi.z, p.z)};
    }
}

V3 ClosestOnTriangle(V3 p, V3 a, V3 b, V3 c, double bary[3]) {
    const V3 ab = b - a, ac = c - a, ap = p - a;
    const double d1 = Dot(ab, ap), d2 = Dot(ac, ap);
    auto set = [&](double u, double v, double w) {
        bary[0] = u;
        bary[1] = v;
        bary[2] = w;
        return a * u + b * v + c * w;
    };
    if (d1 <= 0 && d2 <= 0) return set(1, 0, 0);
    const V3 bp = p - b;
    const double d3 = Dot(ab, bp), d4 = Dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return set(0, 1, 0);
    const double vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const double v = d1 - d3 != 0 ? d1 / (d1 - d3) : 0;
        return set(1 - v, v, 0);
    }
    const V3 cp = p - c;
    const double d5 = Dot(ab, cp), d6 = Dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return set(0, 0, 1);
    const double vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
        const double w = d2 - d6 != 0 ? d2 / (d2 - d6) : 0;
        return set(1 - w, 0, w);
    }
    const double va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
        const double den = (d4 - d3) + (d5 - d6);
        const double w = den != 0 ? (d4 - d3) / den : 0;
        return set(0, 1 - w, w);
    }
    const double sum = va + vb + vc;
    if (!(sum != 0)) return set(1, 0, 0);  // a degenerate triangle: its first corner
    const double v = vb / sum, w = vc / sum;
    return set(1 - v - w, v, w);
}

namespace {

double BoxDistance2(V3 p, V3 lo, V3 hi) {
    double d = 0;
    for (int k = 0; k < 3; ++k) {
        const double x = Get(p, k), l = Get(lo, k), h = Get(hi, k);
        const double e = x < l ? l - x : x > h ? x - h : 0;
        d += e * e;
    }
    return d;
}

bool SegmentHitsBox(V3 p, V3 q, V3 lo, V3 hi) {
    double t0 = 0, t1 = 1;
    for (int k = 0; k < 3; ++k) {
        const double o = Get(p, k), d = Get(q, k) - o, l = Get(lo, k), h = Get(hi, k);
        if (d == 0) {
            if (o < l || o > h) return false;
            continue;
        }
        double a = (l - o) / d, b = (h - o) / d;
        if (a > b) std::swap(a, b);
        t0 = std::max(t0, a);
        t1 = std::min(t1, b);
        if (t0 > t1) return false;
    }
    return true;
}

// Moller-Trumbore: the open segment's t in (1e-6, 1 - 1e-6), else -1.
double SegmentTriangleT(V3 p, V3 q, V3 a, V3 b, V3 c) {
    const V3 d = q - p, e1 = b - a, e2 = c - a;
    const V3 h = Cross(d, e2);
    const double det = Dot(e1, h);
    if (std::fabs(det) < 1e-18) return -1;
    const double inv = 1.0 / det;
    const V3 s = p - a;
    const double u = Dot(s, h) * inv;
    if (u < 0 || u > 1) return -1;
    const V3 qv = Cross(s, e1);
    const double v = Dot(d, qv) * inv;
    if (v < 0 || u + v > 1) return -1;
    const double t = Dot(e2, qv) * inv;
    return t > 1e-6 && t < 1 - 1e-6 ? t : -1;
}
bool SegmentHitsTriangle(V3 p, V3 q, V3 a, V3 b, V3 c) { return SegmentTriangleT(p, q, a, b, c) >= 0; }

} // namespace

void TriangleTree::Build(const Mesh& m, std::vector<uint32_t> triangles) {
    _mesh = &m;
    _nodes.clear();
    _tris = std::move(triangles);
    if (_tris.empty()) return;
    std::vector<V3> centres(m.TriangleCount());
    for (uint32_t t : _tris) {
        centres[t] = (Pos(m, m.triangles[t * 3]) + Pos(m, m.triangles[t * 3 + 1]) + Pos(m, m.triangles[t * 3 + 2]))
                     * (1.0 / 3.0);
    }
    _nodes.reserve(_tris.size() / 2 + 1);
    _nodes.push_back({});
    Split(0, 0, static_cast<uint32_t>(_tris.size()), centres);
}

void TriangleTree::Split(uint32_t node, uint32_t first, uint32_t count, std::vector<V3>& centres) {
    const Mesh& m = *_mesh;
    V3 lo = Pos(m, m.triangles[_tris[first] * 3]), hi = lo;
    for (uint32_t i = first; i < first + count; ++i) {
        for (int k = 0; k < 3; ++k) {
            const V3 p = Pos(m, m.triangles[_tris[i] * 3 + k]);
            lo = {std::min(lo.x, p.x), std::min(lo.y, p.y), std::min(lo.z, p.z)};
            hi = {std::max(hi.x, p.x), std::max(hi.y, p.y), std::max(hi.z, p.z)};
        }
    }
    _nodes[node].lo = lo;
    _nodes[node].hi = hi;
    if (count <= 4) {
        _nodes[node].left = first;
        _nodes[node].count = count;
        return;
    }
    const V3 ext = hi - lo;
    const int axis = ext.x >= ext.y && ext.x >= ext.z ? 0 : ext.y >= ext.z ? 1 : 2;
    std::sort(_tris.begin() + first, _tris.begin() + first + count, [&](uint32_t a, uint32_t b) {
        const double ca = Get(centres[a], axis), cb = Get(centres[b], axis);
        return ca != cb ? ca < cb : a < b;
    });
    const uint32_t half = count / 2;
    const uint32_t left = static_cast<uint32_t>(_nodes.size());
    _nodes.push_back({});
    _nodes.push_back({});
    _nodes[node].left = left;
    _nodes[node].count = 0;
    Split(left, first, half, centres);
    Split(left + 1, first + half, count - half, centres);
}

TriangleTree::Hit TriangleTree::Closest(V3 p) const {
    Hit best;
    best.distance = INFINITY;
    if (_nodes.empty()) return best;
    double best2 = INFINITY;
    uint32_t stack[64];
    int top = 0;
    stack[top++] = 0;
    const Mesh& m = *_mesh;
    while (top) {
        const Node& n = _nodes[stack[--top]];
        if (BoxDistance2(p, n.lo, n.hi) > best2) continue;
        if (n.count) {
            for (uint32_t i = n.left; i < n.left + n.count; ++i) {
                const uint32_t t = _tris[i];
                double bary[3];
                const V3 q = ClosestOnTriangle(p, Pos(m, m.triangles[t * 3]), Pos(m, m.triangles[t * 3 + 1]),
                                               Pos(m, m.triangles[t * 3 + 2]), bary);
                const V3 d = q - p;
                const double d2 = Dot(d, d);
                if (d2 < best2 || (d2 == best2 && t < best.triangle)) {
                    best2 = d2;
                    best.triangle = t;
                    best.point = q;
                    for (int k = 0; k < 3; ++k) best.bary[k] = bary[k];
                }
            }
            continue;
        }
        // Nearer child last, so it is searched first.
        const double dl = BoxDistance2(p, _nodes[n.left].lo, _nodes[n.left].hi);
        const double dr = BoxDistance2(p, _nodes[n.left + 1].lo, _nodes[n.left + 1].hi);
        if (top + 2 > 64) continue;  // depth is log2 of the triangles: never near 64
        if (dl <= dr) {
            stack[top++] = n.left + 1;
            stack[top++] = n.left;
        } else {
            stack[top++] = n.left;
            stack[top++] = n.left + 1;
        }
    }
    best.distance = std::sqrt(best2);
    return best;
}

bool TriangleTree::Blocks(V3 p, V3 q, uint32_t skip, const Adjacency* adjacency) const {
    if (_nodes.empty()) return false;
    const Mesh& m = *_mesh;
    auto touches = [&](uint32_t t) {
        if (skip == UINT32_MAX) return false;
        for (int k = 0; k < 3; ++k) {
            const uint32_t v = m.triangles[t * 3 + k];
            if (v == skip) return true;
            if (adjacency) {
                for (uint32_t i = adjacency->start[skip]; i < adjacency->start[skip + 1]; ++i) {
                    if (adjacency->next[i] == v) return true;
                }
            }
        }
        return false;
    };
    uint32_t stack[64];
    int top = 0;
    stack[top++] = 0;
    while (top) {
        const Node& n = _nodes[stack[--top]];
        if (!SegmentHitsBox(p, q, n.lo, n.hi)) continue;
        if (n.count) {
            for (uint32_t i = n.left; i < n.left + n.count; ++i) {
                const uint32_t t = _tris[i];
                if (touches(t)) continue;
                if (SegmentHitsTriangle(p, q, Pos(m, m.triangles[t * 3]), Pos(m, m.triangles[t * 3 + 1]),
                                        Pos(m, m.triangles[t * 3 + 2]))) {
                    return true;
                }
            }
            continue;
        }
        if (top + 2 > 64) continue;
        stack[top++] = n.left;
        stack[top++] = n.left + 1;
    }
    return false;
}

TriangleTree::Hit TriangleTree::FirstHit(V3 p, V3 q, uint32_t skip, const Adjacency* adjacency) const {
    Hit hit;
    hit.distance = 2;
    if (_nodes.empty()) return hit;
    const Mesh& m = *_mesh;
    auto touches = [&](uint32_t t) {
        if (skip == UINT32_MAX) return false;
        for (int k = 0; k < 3; ++k) {
            const uint32_t v = m.triangles[t * 3 + k];
            if (v == skip) return true;
            if (adjacency) {
                for (uint32_t i = adjacency->start[skip]; i < adjacency->start[skip + 1]; ++i) {
                    if (adjacency->next[i] == v) return true;
                }
            }
        }
        return false;
    };
    uint32_t stack[64];
    int top = 0;
    stack[top++] = 0;
    while (top) {
        const Node& n = _nodes[stack[--top]];
        if (!SegmentHitsBox(p, p + (q - p) * std::min(1.0, hit.distance), n.lo, n.hi)) continue;
        if (n.count) {
            for (uint32_t i = n.left; i < n.left + n.count; ++i) {
                const uint32_t t = _tris[i];
                if (touches(t)) continue;
                const double at = SegmentTriangleT(p, q, Pos(m, m.triangles[t * 3]), Pos(m, m.triangles[t * 3 + 1]),
                                                   Pos(m, m.triangles[t * 3 + 2]));
                if (at >= 0 && (at < hit.distance || (at == hit.distance && t < hit.triangle))) {
                    hit.distance = at;
                    hit.triangle = t;
                }
            }
            continue;
        }
        if (top + 2 > 64) continue;
        stack[top++] = n.left;
        stack[top++] = n.left + 1;
    }
    if (hit.triangle == UINT32_MAX) hit.distance = 0;
    else hit.point = p + (q - p) * hit.distance;
    return hit;
}

int64_t NowNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

double MsSince(int64_t startNs) { return static_cast<double>(NowNs() - startNs) / 1e6; }

} // namespace magerie::mesh::bind::detail
