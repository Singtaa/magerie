// Heat diffusion (Baran and Popovic, "Automatic Rigging and Animation of 3D
// Characters", SIGGRAPH 2007, https://doi.org/10.1145/1276377.1276467; the
// same solve as Blender's meshlaplacian.cc,
// https://github.com/blender/blender/blob/main/source/blender/editors/armature/meshlaplacian.cc):
// for each bone b, solve (L + M H) w_b = M H p_b over the surface, where L is
// the cotangent Laplacian, M each vertex's area, H_i = 1 / d_i^2 with d_i the
// distance to the nearest bone vertex i can see (a straight line to it
// crossing no triangle), and p_b(i) = 1 when b is that bone.
//
// Its known failure: a vertex that sees no bone has H = 0 and takes heat
// only through the surface, and a piece none of whose vertices sees a bone
// (a separate belt, an eye, a finger whose own surface hides the next
// finger's bone) has nothing to solve: Blender's "Bone Heat Weighting:
// failed to find solution". Those pieces are returned as failed, for the
// caller to bind another way and to report.
//
// Negative cotangents (obtuse triangles) are clamped to 0, so the weights
// stay between 0 and 1. Factored once, solved a bone at a time.

#include "mesh/bind/BindInternal.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh::bind::detail {

VoxelDistances HeatWeights(const Mesh& m, const std::vector<Bone>& bones, const std::vector<uint32_t>& shellOf,
                           uint32_t shellCount, std::vector<uint8_t>& failedShells, Progress& progress,
                           Report& report) {
    const int64_t t0 = NowNs();
    const uint32_t nv = m.VertexCount(), nt = m.TriangleCount(), nb = static_cast<uint32_t>(bones.size());
    VoxelDistances out;
    out.start.assign(nv + 1, 0);
    failedShells.assign(shellCount, 1);

    const Adjacency adj = MakeAdjacency(m);
    std::vector<uint32_t> all(nt);
    for (uint32_t t = 0; t < nt; ++t) all[t] = t;
    TriangleTree tree;
    tree.Build(m, all);

    // The nearest visible bone(s) of every vertex.
    std::vector<double> H(nv, 0);
    std::vector<std::vector<uint16_t>> nearest(nv);
    std::vector<std::pair<double, uint32_t>> byDistance(nb);
    if (!progress.Phase(0, 0.3, "visibility")) return out.cancelled = true, out;
    for (uint32_t v = 0; v < nv; ++v) {
        if (!progress.Tick(v, nv)) return out.cancelled = true, out;
        const V3 p = Pos(m, v);
        for (uint32_t b = 0; b < nb; ++b) byDistance[b] = {SegmentDistance(p, bones[b].a, bones[b].b), b};
        std::sort(byDistance.begin(), byDistance.end());
        double found = -1;
        for (const auto& [d, b] : byDistance) {
            if (found >= 0 && d > found * (1 + 1e-4)) break;
            const V3 ab = bones[b].b - bones[b].a;
            const double len2 = Dot(ab, ab);
            double t = len2 > 0 ? Dot(p - bones[b].a, ab) / len2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const V3 q = bones[b].a + ab * t;
            if (tree.Blocks(p, q, v, &adj)) continue;
            if (found < 0) found = d;
            nearest[v].push_back(static_cast<uint16_t>(b));
        }
        if (found < 0) {
            report.noVisibleBone.push_back(v);
            continue;
        }
        const double d = std::max(found, 1e-6);
        H[v] = 1.0 / (d * d);
        failedShells[shellOf[v]] = 0;
    }

    // The cotangent Laplacian and the vertex areas.
    V3 lo, hi;
    Bounds(m, lo, hi);
    const double diag = Len(hi - lo);
    const double areaEps = 1e-14 * diag * diag;
    std::vector<double> area(nv, 0);
    std::vector<double> offw(adj.next.size(), 0);
    auto edgeSlot = [&](uint32_t a, uint32_t b) {
        const auto first = adj.next.begin() + adj.start[a], last = adj.next.begin() + adj.start[a + 1];
        return static_cast<size_t>(std::lower_bound(first, last, b) - adj.next.begin());
    };
    for (uint32_t t = 0; t < nt; ++t) {
        const uint32_t vs[3] = {m.triangles[t * 3], m.triangles[t * 3 + 1], m.triangles[t * 3 + 2]};
        const V3 a = Pos(m, vs[0]), b = Pos(m, vs[1]), c = Pos(m, vs[2]);
        const double twice = Len(Cross(b - a, c - a));
        if (!(twice > 2 * areaEps) || vs[0] == vs[1] || vs[1] == vs[2] || vs[0] == vs[2]) continue;
        for (int k = 0; k < 3; ++k) area[vs[k]] += twice / 6;
        for (int k = 0; k < 3; ++k) {
            const uint32_t o = vs[k], i = vs[(k + 1) % 3], j = vs[(k + 2) % 3];
            const V3 e1 = Pos(m, i) - Pos(m, o), e2 = Pos(m, j) - Pos(m, o);
            const double cot = Dot(e1, e2) / twice;
            offw[edgeSlot(i, j)] += cot * 0.5;
            offw[edgeSlot(j, i)] += cot * 0.5;
        }
    }
    for (double& w : offw) w = std::max(0.0, w);
    std::vector<double> diagA(nv, 0);
    std::vector<uint8_t> fixed(nv, 0);  // a row solved as identity: no area, or its shell failed
    for (uint32_t v = 0; v < nv; ++v) {
        double s = 0;
        for (uint32_t i = adj.start[v]; i < adj.start[v + 1]; ++i) s += offw[i];
        diagA[v] = s + area[v] * H[v];
        if (failedShells[shellOf[v]] || !(area[v] > 0) || !(diagA[v] > 0)) {
            fixed[v] = 1;
            diagA[v] = 1;
        }
    }
    // Which bones are anyone's nearest: the rest solve to zero.
    std::vector<uint32_t> live;
    {
        std::vector<uint8_t> used(nb, 0);
        for (uint32_t v = 0; v < nv; ++v) {
            for (uint16_t b : nearest[v]) used[b] = 1;
        }
        for (uint32_t b = 0; b < nb; ++b) {
            if (used[b]) live.push_back(b);
        }
    }
    std::vector<float> heat(static_cast<size_t>(nv) * nb, 0.0f);

    // A direct solve: the matrix factored once (Cholesky over its envelope,
    // rows in reverse Cuthill-McKee order, so a limb's band is about one
    // ring of vertices wide), then two triangular solves a bone. Conjugate
    // gradients did not converge on fine box-modeled grids, where the
    // Laplacian outweighs H by a thousand times.
    std::vector<uint32_t> order;  // new row -> vertex
    order.reserve(nv);
    {
        std::vector<uint8_t> seen(nv, 0);
        auto degree = [&](uint32_t v) { return adj.start[v + 1] - adj.start[v]; };
        std::vector<uint32_t> level, nbr;
        auto bfs = [&](uint32_t from, std::vector<uint8_t>& mark, std::vector<uint32_t>& out) {
            out.clear();
            out.push_back(from);
            mark[from] = 1;
            for (size_t i = 0; i < out.size(); ++i) {
                const uint32_t v = out[i];
                nbr.clear();
                for (uint32_t k = adj.start[v]; k < adj.start[v + 1]; ++k) {
                    const uint32_t u = adj.next[k];
                    if (!mark[u]) nbr.push_back(u);
                }
                std::sort(nbr.begin(), nbr.end(), [&](uint32_t x, uint32_t y) {
                    return degree(x) != degree(y) ? degree(x) < degree(y) : x < y;
                });
                for (uint32_t u : nbr) {
                    if (mark[u]) continue;
                    mark[u] = 1;
                    out.push_back(u);
                }
            }
        };
        std::vector<uint8_t> scratch(nv, 0);
        for (uint32_t s0 = 0; s0 < nv; ++s0) {
            if (seen[s0]) continue;
            // A far vertex of this piece to start from: the last a search reaches.
            bfs(s0, scratch, level);
            uint32_t start = level.back();
            for (uint32_t v : level) scratch[v] = 0;
            bfs(start, seen, level);
            order.insert(order.end(), level.rbegin(), level.rend());
        }
    }
    std::vector<uint32_t> rank(nv);
    for (uint32_t i = 0; i < nv; ++i) rank[order[i]] = i;
    std::vector<uint32_t> first(nv), rowStart(nv + 1, 0);
    for (uint32_t i = 0; i < nv; ++i) {
        const uint32_t v = order[i];
        uint32_t f = i;
        if (!fixed[v]) {
            for (uint32_t k = adj.start[v]; k < adj.start[v + 1]; ++k) {
                if (!fixed[adj.next[k]]) f = std::min(f, rank[adj.next[k]]);
            }
        }
        first[i] = f;
        rowStart[i + 1] = rowStart[i] + (i - f + 1);
    }
    // L's row i holds columns first[i] .. i.
    std::vector<double> L(rowStart[nv], 0.0);
    for (uint32_t i = 0; i < nv; ++i) {
        const uint32_t v = order[i];
        L[rowStart[i + 1] - 1] = diagA[v];
        if (fixed[v]) continue;
        for (uint32_t k = adj.start[v]; k < adj.start[v + 1]; ++k) {
            const uint32_t u = adj.next[k];
            const uint32_t j = rank[u];
            if (j < i && !fixed[u]) L[rowStart[i] + (j - first[i])] = -offw[k];
        }
    }
    if (!progress.Phase(0.3, 0.7, "factor")) return out.cancelled = true, out;
    for (uint32_t i = 0; i < nv; ++i) {
        if (!progress.Tick(i, nv)) return out.cancelled = true, out;
        double* Li = &L[rowStart[i]];
        for (uint32_t j = first[i]; j <= i; ++j) {
            const double* Lj = &L[rowStart[j]];
            const uint32_t k0 = std::max(first[i], first[j]);
            double sum = Li[j - first[i]];
            for (uint32_t k = k0; k < j; ++k) sum -= Li[k - first[i]] * Lj[k - first[j]];
            if (j < i) {
                Li[j - first[i]] = sum / Lj[j - first[j]];
            } else {
                Li[i - first[i]] = std::sqrt(sum > 1e-300 ? sum : 1e-300);
            }
        }
    }
    std::vector<double> y(nv);
    if (!progress.Phase(0.7, 1, "solve")) return out.cancelled = true, out;
    uint64_t solved = 0;
    for (uint32_t b : live) {
        if (!progress.Tick(solved++, live.size())) return out.cancelled = true, out;
        for (uint32_t i = 0; i < nv; ++i) {
            const uint32_t v = order[i];
            double share = 0;
            for (uint16_t nb_ : nearest[v]) {
                if (nb_ == b) share = 1.0 / nearest[v].size();
            }
            y[i] = fixed[v] ? share : area[v] * H[v] * share;
        }
        for (uint32_t i = 0; i < nv; ++i) {
            const double* Li = &L[rowStart[i]];
            double sum = y[i];
            for (uint32_t k = first[i]; k < i; ++k) sum -= Li[k - first[i]] * y[k];
            y[i] = sum / Li[i - first[i]];
        }
        for (uint32_t i = nv; i-- > 0;) {
            const double* Li = &L[rowStart[i]];
            y[i] /= Li[i - first[i]];
            for (uint32_t k = first[i]; k < i; ++k) y[k] -= Li[k - first[i]] * y[i];
        }
        for (uint32_t i = 0; i < nv; ++i) {
            const double w = y[i];
            heat[static_cast<size_t>(order[i]) * nb + b] = static_cast<float>(w < 0 ? 0 : w > 1 ? 1 : w);
        }
    }

    std::vector<std::pair<uint16_t, float>> row;
    for (uint32_t v = 0; v < nv; ++v) {
        row.clear();
        if (!failedShells[shellOf[v]]) {
            for (uint32_t b = 0; b < nb; ++b) {
                const float w = heat[static_cast<size_t>(v) * nb + b];
                if (w > 1e-4f) row.emplace_back(static_cast<uint16_t>(b), w);
            }
            std::sort(row.begin(), row.end(), [](const auto& a, const auto& b) {
                return a.second != b.second ? a.second > b.second : a.first < b.first;
            });
            if (row.size() > 8) row.resize(8);
        }
        out.pairs.insert(out.pairs.end(), row.begin(), row.end());
        out.start[v + 1] = static_cast<uint32_t>(out.pairs.size());
    }
    report.solveMs = MsSince(t0);
    return out;
}

} // namespace magerie::mesh::bind::detail
