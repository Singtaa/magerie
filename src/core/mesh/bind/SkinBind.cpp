#include "mesh/bind/BindInternal.h"
#include "mesh/MeshPrimitives.h"
#include "mesh/MeshSides.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <unordered_map>

namespace magerie::mesh::bind {

using namespace detail;

namespace {

std::string Fmt(const char* format, double a, double b = 0, double c = 0) {
    char buf[256];
    std::snprintf(buf, sizeof buf, format, a, b, c);
    return buf;
}

// The weight a bone takes from its distance d, given the vertex's nearest
// distance n: Maya's Falloff on d scaled to the nearest, (1 - a) x + a x^2,
// inverse squared, so the nearest bone sits at x = 1 and a bone twice as far
// at x = 2. Two choices go past the paper (whose weight equation we could
// not read; see README):
//  - the scale is min(n, reach), reach twice the mesh's median nearest
//    distance: far from every bone (down a cape, along a long tail) a bone's
//    weight goes by how much farther it is, not how many times, so a piece
//    keeps the blend of the place it hangs from instead of fading to even;
//  - x past kTaperFrom fades to nothing by kTaperTo, so a bone many times
//    farther than the nearest (the next finger, the spine from an arm) takes
//    exactly 0, not the 1 or 2 per cent an inverse power leaves.
constexpr double kTaperFrom = 2.5, kTaperTo = 4.0;

double Falloff(double x, double alpha) {
    if (x >= kTaperTo) return 0;
    const double f = (1 - alpha) * x + alpha * x * x;
    double w = 1.0 / (f * f);
    if (x > kTaperFrom) {
        const double t = (kTaperTo - x) / (kTaperTo - kTaperFrom);
        w *= t * t * (3 - 2 * t);
    }
    return w;
}

// (joint, distance) pairs, one a joint at its nearest bone, to weights.
void DistancesToRow(std::vector<std::pair<uint16_t, double>>& pairs, double floor, double reach, double alpha) {
    std::sort(pairs.begin(), pairs.end(), [](const auto& a, const auto& b) {
        return a.first != b.first ? a.first < b.first : a.second < b.second;
    });
    pairs.erase(std::unique(pairs.begin(), pairs.end(), [](const auto& a, const auto& b) { return a.first == b.first; }),
                pairs.end());
    double nearest = INFINITY;
    for (auto& p : pairs) {
        p.second = std::max(p.second, floor);
        nearest = std::min(nearest, p.second);
    }
    const double scale = std::min(nearest, std::max(reach, floor));
    for (auto& p : pairs) p.second = Falloff(1 + (p.second - nearest) / scale, alpha);
}

// Twice the median of each vertex's nearest distance: how far "near" goes.
double Reach(std::vector<double> nearest) {
    if (nearest.empty()) return INFINITY;
    const size_t mid = nearest.size() / 2;
    std::nth_element(nearest.begin(), nearest.begin() + static_cast<std::ptrdiff_t>(mid), nearest.end());
    return 2 * nearest[mid];
}

std::string Joined(const std::vector<uint32_t>& xs, size_t limit = 12) {
    std::string s;
    for (size_t i = 0; i < xs.size() && i < limit; ++i) s += (i ? ", " : "") + std::to_string(xs[i]);
    if (xs.size() > limit) s += ", ...";
    return s;
}

} // namespace

std::vector<uint32_t> Shells(const Mesh& m, uint32_t* count) {
    const uint32_t nv = m.VertexCount();
    std::vector<uint32_t> parent(nv);
    for (uint32_t v = 0; v < nv; ++v) parent[v] = v;
    auto find = [&](uint32_t v) {
        while (parent[v] != v) v = parent[v] = parent[parent[v]];
        return v;
    };
    for (size_t t = 0; t + 2 < m.triangles.size(); t += 3) {
        for (int k = 1; k < 3; ++k) {
            const uint32_t a = find(m.triangles[t]), b = find(m.triangles[t + k]);
            if (a != b) parent[std::max(a, b)] = std::min(a, b);  // the root is the lowest vertex
        }
    }
    std::vector<uint32_t> id(nv, UINT32_MAX), out(nv);
    uint32_t n = 0;
    for (uint32_t v = 0; v < nv; ++v) {
        const uint32_t r = find(v);
        if (id[r] == UINT32_MAX) id[r] = n++;
        out[v] = id[r];
    }
    if (count) *count = n;
    return out;
}

BindResult Bind(const Mesh& m, const Skeleton& s, const BindOptions& o) {
    const int64_t t0 = NowNs();
    BindResult res;
    if (std::string e = CheckMesh(m); !e.empty()) return res.error = e, res;
    if (std::string e = CheckSkeleton(s); !e.empty()) return res.error = e, res;
    const uint32_t nv = m.VertexCount(), nj = s.JointCount();
    if (!o.vertices.empty() && o.vertices.size() != nv) return res.error = "vertices needs a byte a vertex", res;
    if (!o.joints.empty() && o.joints.size() != nj) return res.error = "joints needs a byte a joint", res;
    if (!o.vertices.empty() && o.previous.VertexCount() != nv) {
        return res.error = "rebinding a selection needs the previous weights, a row a vertex", res;
    }
    if (o.previous.joint.size() != o.previous.weight.size()) return res.error = "previous weights are malformed", res;
    if (!(o.falloff >= 0 && o.falloff <= 1)) return res.error = "falloff must be 0 to 1", res;
    const std::vector<Bone> bones = MakeBones(s, o.joints);
    if (bones.empty()) return res.error = "no joint may take weight", res;

    Report& r = res.report;
    Progress progress(o.progress);
    auto cancelled = [&]() {
        BindResult c;
        c.error = "cancelled";
        c.report.cancelled = true;
        c.report.milliseconds = MsSince(t0);
        return c;
    };
    r.vertices = nv;
    r.triangles = m.TriangleCount();
    r.joints = nj;
    for (uint32_t t = 0; t < m.TriangleCount(); ++t) {
        const uint32_t a = m.triangles[t * 3], b = m.triangles[t * 3 + 1], c = m.triangles[t * 3 + 2];
        if (a == b || b == c || a == c || !(Len(Cross(Pos(m, b) - Pos(m, a), Pos(m, c) - Pos(m, a))) > 0)) {
            ++r.degenerateTriangles;
        }
    }
    uint32_t shellCount = 0;
    const std::vector<uint32_t> shellOf = Shells(m, &shellCount);
    auto selected = [&](uint32_t v) { return o.vertices.empty() || o.vertices[v] != 0; };

    res.weights = o.vertices.empty() ? Weights{} : o.previous;
    ResizeWeights(res.weights, nv);
    if (o.vertices.empty()) {
        std::fill(res.weights.joint.begin(), res.weights.joint.end(), uint16_t{0});
        std::fill(res.weights.weight.begin(), res.weights.weight.end(), 0.0f);
    }

    std::vector<uint8_t> shellSelected(shellCount, 0);
    for (uint32_t v = 0; v < nv; ++v) {
        if (selected(v)) shellSelected[shellOf[v]] = 1;
    }

    // 0 geodesic, 1 heat, 2 nearest (straight line).
    std::vector<uint8_t> how(shellCount, o.method == Method::Heat ? 1 : 0);
    std::vector<std::string> why(shellCount);
    VoxelDistances heat, geo;
    bool haveGeo = false;
    if (o.method == Method::Heat) {
        std::vector<uint8_t> failed;
        progress.Span(0, 0.6);
        heat = HeatWeights(m, bones, shellOf, shellCount, failed, progress, r);
        if (heat.cancelled) return cancelled();
        for (uint32_t sh = 0; sh < shellCount; ++sh) {
            if (failed[sh] && shellSelected[sh]) {
                how[sh] = 0;
                why[sh] = "heat diffusion found no bone this piece can see (its known failure on separate pieces)";
            }
        }
        if (!r.noVisibleBone.empty()) {
            r.notices.push_back(std::to_string(r.noVisibleBone.size())
                                + " vertices see no bone in a straight line; heat reached them only across the surface");
        }
    }
    const bool needGeo = std::find(how.begin(), how.end(), uint8_t{0}) != how.end();
    if (needGeo) {
        progress.Span(o.method == Method::Heat ? 0.6 : 0, 0.05);
        if (!progress.Phase(0, 1, "resolution")) return cancelled();
        const int64_t tp = NowNs();
        const ResolutionPick pick = PickFor(m, bones, s, o.resolution, o.budgetMs);
        r.pickMs = MsSince(tp);
        r.wantedResolution = pick.wanted;
        r.thinnestGap = pick.thinnestGap;
        r.closeVertices = pick.closeVertices;
        r.predictedMs = pick.predictedMs;
        if (pick.budgetLimited) {
            r.notices.push_back("the thinnest gap asked for resolution " + std::to_string(pick.wanted) + "; the "
                                + Fmt("%.0f", o.budgetMs) + " ms budget held it to "
                                + std::to_string(pick.resolution));
        }
        if (pick.closeVertices) {
            r.notices.push_back(std::to_string(pick.closeVertices) + " vertices sit nearer another limb than 3 voxels ("
                                + Fmt("%.3g m", 3 * pick.voxelSize)
                                + "): their weights may cross the gap; raise the resolution");
        }
        progress.Span(o.method == Method::Heat ? 0.6 : 0.05, 0.95);
        geo = GeodesicDistances(m, bones, pick.resolution, shellOf, progress, r);
        if (geo.cancelled) return cancelled();
        haveGeo = true;
        for (uint32_t v = 0; v < nv; ++v) {
            const uint32_t sh = shellOf[v];
            if (how[sh] == 0 && selected(v) && geo.start[v] == geo.start[v + 1]) {
                how[sh] = 2;
                if (why[sh].empty()) why[sh] = "no bone reaches it through the voxelised solid (a gap around it, or its bones outside it)";
                else why[sh] += "; then no bone reached it through the voxel solid either";
            }
        }
    }

    const int64_t tw = NowNs();
    progress.Span(0.95, 1);
    if (!progress.Phase(0, 1, "weights")) return cancelled();
    const double floor = haveGeo ? 0.25 * r.voxelSize : 1e-6;
    double reach = INFINITY;
    if (haveGeo) {
        std::vector<double> nearest;
        for (uint32_t v = 0; v < nv; ++v) {
            if (geo.start[v] < geo.start[v + 1]) nearest.push_back(geo.pairs[geo.start[v]].second);
        }
        reach = Reach(std::move(nearest));
    }
    std::vector<std::pair<uint16_t, double>> pairs;
    std::vector<std::pair<double, uint32_t>> straight(bones.size());
    for (uint32_t v = 0; v < nv; ++v) {
        if (!selected(v)) continue;
        pairs.clear();
        const uint32_t sh = shellOf[v];
        if (how[sh] == 1) {
            for (uint32_t i = heat.start[v]; i < heat.start[v + 1]; ++i) {
                pairs.emplace_back(bones[heat.pairs[i].first].joint, heat.pairs[i].second);
            }
        } else if (how[sh] == 0) {
            for (uint32_t i = geo.start[v]; i < geo.start[v + 1]; ++i) {
                pairs.emplace_back(bones[geo.pairs[i].first].joint, geo.pairs[i].second);
            }
            DistancesToRow(pairs, floor, reach, o.falloff);
        } else {
            const V3 p = Pos(m, v);
            for (uint32_t b = 0; b < bones.size(); ++b) straight[b] = {SegmentDistance(p, bones[b].a, bones[b].b), b};
            std::sort(straight.begin(), straight.end());
            for (size_t k = 0; k < straight.size() && k < 8; ++k) {
                pairs.emplace_back(bones[straight[k].second].joint, straight[k].first);
            }
            DistancesToRow(pairs, floor, reach, o.falloff);
        }
        WriteRow(pairs, o.maxInfluences, o.minWeight, res.weights, v);
        if (!(res.weights.weight[v * 4] > 0)) r.unweighted.push_back(v);
    }
    r.weightMs = MsSince(tw);

    // The shells, in order of their first vertex.
    {
        std::vector<uint32_t> first(shellCount, UINT32_MAX), size(shellCount, 0);
        for (uint32_t v = 0; v < nv; ++v) {
            first[shellOf[v]] = std::min(first[shellOf[v]], v);
            ++size[shellOf[v]];
        }
        static const char* names[3] = {"geodesic", "heat", "nearest"};
        for (uint32_t sh = 0; sh < shellCount; ++sh) {
            ShellNote note;
            note.shell = sh;
            note.vertices = size[sh];
            note.firstVertex = first[sh];
            note.method = shellSelected[sh] ? names[how[sh]] : "kept";
            const bool fell = shellSelected[sh] && how[sh] != (o.method == Method::Heat ? 1 : 0);
            if (fell) {
                note.reason = why[sh];
                r.fellBack.push_back(sh);
            }
            r.shells.push_back(note);
        }
    }
    {
        std::vector<uint8_t> owns(nj, 0), used(nj, 0);
        for (const Bone& b : bones) owns[b.joint] = 1;
        for (uint32_t v = 0; v < nv; ++v) {
            for (int k = 0; k < 4; ++k) {
                if (res.weights.weight[v * 4 + k] > 0) used[res.weights.joint[v * 4 + k]] = 1;
            }
        }
        for (uint32_t j = 0; j < nj; ++j) {
            if (owns[j] && !used[j]) r.jointsWithNoVertices.push_back(j);
        }
    }

    if (!r.fellBack.empty()) {
        r.notices.push_back(std::to_string(r.fellBack.size()) + " of " + std::to_string(shellCount)
                            + " pieces fell back (shells " + Joined(r.fellBack) + "): see each shell's reason");
    }
    if (!r.jointsOutside.empty()) {
        r.notices.push_back("joints " + Joined(r.jointsOutside)
                            + " lie outside the mesh: their bones touch no solid voxel, so they bind nothing through it");
    }
    if (!r.jointsWithNoVertices.empty()) {
        r.notices.push_back("joints " + Joined(r.jointsWithNoVertices) + " took no vertex");
    }
    if (!r.unweighted.empty()) r.notices.push_back(std::to_string(r.unweighted.size()) + " vertices have no joint");
    if (r.degenerateTriangles) {
        r.notices.push_back(std::to_string(r.degenerateTriangles) + " triangles have no area (left out of the heat solve)");
    }
    if (r.inwardShells) {
        r.notices.push_back(std::to_string(r.inwardShells) + " closed pieces face inward; their inside was read the other way round");
    }
    if (haveGeo && r.solidVoxels) {
        r.notices.push_back(Fmt("voxels %.4g m", r.voxelSize) + ", grid " + std::to_string(r.grid[0]) + " x "
                            + std::to_string(r.grid[1]) + " x " + std::to_string(r.grid[2]) + ", "
                            + std::to_string(r.solidVoxels) + " solid");
    }
    r.milliseconds = MsSince(t0);
    if (!progress.Done("done")) return cancelled();
    res.ok = true;
    return res;
}

ResolutionPick PickResolution(const Mesh& m, const Skeleton& s, const BindOptions& o) {
    ResolutionPick out;
    if (std::string e = CheckMesh(m); !e.empty()) return out.error = e, out;
    if (std::string e = CheckSkeleton(s); !e.empty()) return out.error = e, out;
    if (!o.joints.empty() && o.joints.size() != s.JointCount()) return out.error = "joints needs a byte a joint", out;
    const std::vector<Bone> bones = MakeBones(s, o.joints);
    if (bones.empty()) return out.error = "no joint may take weight", out;
    return PickFor(m, bones, s, o.resolution, o.budgetMs);
}

RigidResult BindRigid(const Mesh& m, const Skeleton& s, const std::vector<uint8_t>& vertices, int32_t joint,
                      Weights& w) {
    RigidResult res;
    if (std::string e = CheckMesh(m); !e.empty()) return res.error = e, res;
    if (std::string e = CheckSkeleton(s); !e.empty()) return res.error = e, res;
    const uint32_t nv = m.VertexCount();
    if (vertices.size() != nv) return res.error = "vertices needs a byte a vertex", res;
    if (joint >= static_cast<int32_t>(s.JointCount()) || joint < -1) return res.error = "no such joint", res;
    ResizeWeights(w, nv);
    V3 centre;
    uint32_t n = 0;
    for (uint32_t v = 0; v < nv; ++v) {
        if (!vertices[v]) continue;
        centre = centre + Pos(m, v);
        ++n;
    }
    if (!n) return res.error = "no vertex is selected", res;
    centre = centre * (1.0 / n);
    if (joint < 0) {
        const std::vector<Bone> bones = MakeBones(s, {});
        double best = INFINITY;
        for (const Bone& b : bones) {
            const double d = SegmentDistance(centre, b.a, b.b);
            if (d < best) {
                best = d;
                joint = b.joint;
            }
        }
    }
    for (uint32_t v = 0; v < nv; ++v) {
        if (!vertices[v]) continue;
        for (int k = 0; k < 4; ++k) {
            w.joint[v * 4 + k] = k ? 0 : static_cast<uint16_t>(joint);
            w.weight[v * 4 + k] = k ? 0.0f : 1.0f;
        }
    }
    res.ok = true;
    res.joint = joint;
    res.vertices = n;
    return res;
}

bool Smooth(const Mesh& m, Weights& w, const std::vector<uint8_t>& vertices, uint32_t iterations, float strength,
            uint32_t maxInfluences, std::string& error) {
    if (std::string e = CheckMesh(m); !e.empty()) return error = e, false;
    const uint32_t nv = m.VertexCount();
    if (w.VertexCount() != nv || w.joint.size() != w.weight.size()) return error = "weights need a row a vertex", false;
    if (!vertices.empty() && vertices.size() != nv) return error = "vertices needs a byte a vertex", false;
    const double s = std::clamp(static_cast<double>(strength), 0.0, 1.0);
    const Adjacency adj = MakeAdjacency(m);
    Weights next = w;
    std::vector<std::pair<uint16_t, double>> pairs;
    for (uint32_t it = 0; it < std::min<uint32_t>(iterations, 1000); ++it) {
        for (uint32_t v = 0; v < nv; ++v) {
            if (!vertices.empty() && !vertices[v]) continue;
            const uint32_t deg = adj.start[v + 1] - adj.start[v];
            if (!deg) continue;
            pairs.clear();
            AppendRow(w, v, 1 - s, pairs);
            for (uint32_t i = adj.start[v]; i < adj.start[v + 1]; ++i) AppendRow(w, adj.next[i], s / deg, pairs);
            WriteRow(pairs, maxInfluences, 1e-3, next, v);
        }
        w = next;
    }
    return true;
}

uint32_t Prune(Weights& w, uint32_t maxInfluences, float minWeight) {
    uint32_t changed = 0;
    std::vector<std::pair<uint16_t, double>> pairs;
    for (uint32_t v = 0; v < w.VertexCount(); ++v) {
        pairs.clear();
        AppendRow(w, v, 1, pairs);
        if (pairs.empty()) continue;
        uint16_t j[4];
        float x[4];
        for (int k = 0; k < 4; ++k) {
            j[k] = w.joint[v * 4 + k];
            x[k] = w.weight[v * 4 + k];
        }
        WriteRow(pairs, maxInfluences, minWeight, w, v);
        for (int k = 0; k < 4; ++k) {
            if (j[k] != w.joint[v * 4 + k] || x[k] != w.weight[v * 4 + k]) {
                ++changed;
                break;
            }
        }
    }
    return changed;
}

MirrorResult MirrorX(const Mesh& m, const Skeleton& s, Weights& w, bool fromPositive, float tolerance,
                     const MirrorPairing& pairing) {
    MirrorResult res;
    if (std::string e = CheckMesh(m); !e.empty()) return res.error = e, res;
    if (std::string e = CheckSkeleton(s); !e.empty()) return res.error = e, res;
    const uint32_t nv = m.VertexCount(), nj = s.JointCount();
    if (w.VertexCount() != nv || w.joint.size() != w.weight.size()) return res.error = "weights need a row a vertex", res;
    const double side = fromPositive ? 1 : -1;
    const double tol = std::max(0.0, static_cast<double>(tolerance));
    V3 lo, hi;
    Bounds(m, lo, hi);
    const double diag = Len(hi - lo);
    const double near = std::max(tol, 0.01 * diag);

    // The pairs the caller decided, by list or by name; -1 for by place.
    std::vector<int32_t> given(nj, -1);
    if (!pairing.pairs.empty()) {
        if (pairing.pairs.size() != nj) return res.error = "pairs needs a slot a joint", res;
        for (uint32_t j = 0; j < nj; ++j) {
            const int32_t k = pairing.pairs[j];
            if (k < -1 || k >= static_cast<int32_t>(nj)) return res.error = "pairs names a joint that is not there", res;
            if (k >= 0 && pairing.pairs[k] != static_cast<int32_t>(j)) {
                res.error = "pairs must be mutual: joint " + std::to_string(j) + " names " + std::to_string(k)
                            + ", which names " + std::to_string(pairing.pairs[k]);
                return res;
            }
            given[j] = k;
        }
    } else if (!pairing.names.empty()) {
        if (pairing.names.size() != nj) return res.error = "names needs a name a joint", res;
        // Without a side function, the one side rule every reader uses
        // (MeshSides: hand.L, ThighL, L_Eye, EXP_L1_Brow, LeftArm): a joint
        // pairs with the one joint named its mirror name.
        if (!pairing.side) {
            std::unordered_map<std::string, std::vector<uint32_t>> byName;
            for (uint32_t j = 0; j < nj; ++j) byName[pairing.names[j]].push_back(j);
            for (uint32_t j = 0; j < nj; ++j) {
                const std::string other = MirrorName(pairing.names[j]);
                if (other == pairing.names[j]) continue;
                const auto it = byName.find(other);
                if (it == byName.end() || it->second.size() != 1 || byName[pairing.names[j]].size() != 1) continue;
                given[j] = static_cast<int32_t>(it->second[0]);
            }
        }
        std::vector<std::pair<int, std::string>> split(pairing.side ? nj : 0);
        for (uint32_t j = 0; j < split.size(); ++j) split[j] = pairing.side(pairing.names[j]);
        // By rest name, then side: a match is the one joint with the same
        // rest on the other side. Two candidates leave it to place.
        std::vector<uint32_t> order(split.size());
        for (uint32_t j = 0; j < order.size(); ++j) order[j] = j;
        std::sort(order.begin(), order.end(), [&](uint32_t a, uint32_t b) {
            if (split[a].second != split[b].second) return split[a].second < split[b].second;
            if (split[a].first != split[b].first) return split[a].first < split[b].first;
            return a < b;
        });
        for (size_t i = 0; i < order.size();) {
            size_t e = i;
            while (e < order.size() && split[order[e]].second == split[order[i]].second) ++e;
            std::vector<uint32_t> left, right, centre;
            for (size_t k = i; k < e; ++k) {
                const int sd = split[order[k]].first;
                (sd > 0 ? left : sd < 0 ? right : centre).push_back(order[k]);
            }
            if (left.size() == 1 && right.size() == 1) {
                given[left[0]] = static_cast<int32_t>(right[0]);
                given[right[0]] = static_cast<int32_t>(left[0]);
            }
            for (uint32_t c : centre) given[c] = static_cast<int32_t>(c);
            i = e;
        }
    }

    res.jointMap.resize(nj);
    for (uint32_t j = 0; j < nj; ++j) {
        const V3 p = JointAt(s, j);
        res.jointMap[j] = static_cast<int32_t>(j);
        if (given[j] >= 0) {
            res.jointMap[j] = given[j];
            ++res.pairedByName;
            const V3 q = JointAt(s, static_cast<uint32_t>(given[j]));
            if (Len(V3{-q.x, q.y, q.z} - p) > near) res.farPairs.push_back(j);
            continue;
        }
        if (std::fabs(p.x) <= tol) continue;
        const V3 q{-p.x, p.y, p.z};
        double best = INFINITY;
        for (uint32_t k = 0; k < nj; ++k) {
            const double d = Len(JointAt(s, k) - q);
            if (d < best) {
                best = d;
                res.jointMap[j] = static_cast<int32_t>(k);
            }
        }
        if (best > near) {
            res.jointMap[j] = static_cast<int32_t>(j);
            res.unpairedJoints.push_back(j);
        }
    }
    std::vector<uint32_t> source;
    for (uint32_t t = 0; t < m.TriangleCount(); ++t) {
        bool ok = true;
        for (int k = 0; k < 3; ++k) ok = ok && side * m.positions[m.triangles[t * 3 + k] * 3] >= -tol;
        if (ok) source.push_back(t);
    }
    if (source.empty()) return res.error = "the source side has no triangles", res;
    TriangleTree tree;
    tree.Build(m, source);
    // Source vertices by cell, for the twin a symmetric mesh has: a vertex
    // within `tolerance` of the mirror copies it exactly. Only without one
    // does the closest surface point decide, which on overlapping pieces
    // could land on another piece's face through the same place.
    const double cell = std::max(tol, 1e-6 * diag) * 2;
    std::vector<std::pair<uint64_t, uint32_t>> cells;
    auto key = [&](V3 p) {
        auto q = [&](double x) { return static_cast<uint64_t>(static_cast<int64_t>(std::floor(x / cell)) + (1LL << 20)) & 0x1FFFFF; };
        return (q(p.x) << 42) | (q(p.y) << 21) | q(p.z);
    };
    for (uint32_t v = 0; v < nv; ++v) {
        if (side * m.positions[v * 3] >= -tol) cells.emplace_back(key(Pos(m, v)), v);
    }
    std::sort(cells.begin(), cells.end());
    auto twin = [&](V3 q) {
        uint32_t best = UINT32_MAX;
        double bestD = tol;
        for (int dz = -1; dz <= 1; ++dz) {
            for (int dy = -1; dy <= 1; ++dy) {
                for (int dx = -1; dx <= 1; ++dx) {
                    const uint64_t k = key({q.x + dx * cell, q.y + dy * cell, q.z + dz * cell});
                    auto it = std::lower_bound(cells.begin(), cells.end(), std::make_pair(k, 0u));
                    for (; it != cells.end() && it->first == k; ++it) {
                        const double d = Len(Pos(m, it->second) - q);
                        if (d < bestD || (d == bestD && it->second < best)) {
                            bestD = d;
                            best = it->second;
                        }
                    }
                }
            }
        }
        return best;
    };
    const Weights before = w;
    std::vector<std::pair<uint16_t, double>> pairs;
    for (uint32_t v = 0; v < nv; ++v) {
        const V3 p = Pos(m, v);
        if (!(side * p.x < -tol)) continue;
        const V3 q{-p.x, p.y, p.z};
        pairs.clear();
        const uint32_t t = twin(q);
        if (t != UINT32_MAX) {
            AppendRow(before, t, 1, pairs);
            for (auto& pr : pairs) pr.first = static_cast<uint16_t>(res.jointMap[pr.first]);
            WriteRow(pairs, 4, 0, w, v);
            ++res.written;
            ++res.twins;
            continue;
        }
        const TriangleTree::Hit hit = tree.Closest(q);
        for (int k = 0; k < 3; ++k) AppendRow(before, m.triangles[hit.triangle * 3 + k], hit.bary[k], pairs);
        for (auto& pr : pairs) pr.first = static_cast<uint16_t>(res.jointMap[pr.first]);
        WriteRow(pairs, 4, 1e-4, w, v);
        ++res.written;
        if (hit.distance > near) ++res.offSurface;
    }
    if (!res.farPairs.empty()) {
        res.notices.push_back("joints " + Joined(res.farPairs)
                              + " are paired by name with a joint not at their mirrored place: the skeleton is not symmetric there");
    }
    if (!res.unpairedJoints.empty()) {
        res.notices.push_back("joints " + Joined(res.unpairedJoints) + " found no mirror; they keep their own weights");
    }
    if (res.offSurface) {
        res.notices.push_back(std::to_string(res.offSurface)
                              + " vertices have no source surface near their mirror: the mesh is not symmetric there");
    }
    res.ok = true;
    return res;
}

TransferResult Transfer(const Mesh& src, const Weights& sw, const Mesh& dst, const TransferOptions& o) {
    const int64_t t0 = NowNs();
    TransferResult res;
    if (std::string e = CheckMesh(src); !e.empty()) return res.error = "source: " + e, res;
    if (std::string e = CheckMesh(dst); !e.empty()) return res.error = "target: " + e, res;
    if (sw.VertexCount() != src.VertexCount() || sw.joint.size() != sw.weight.size()) {
        return res.error = "the source weights need a row a source vertex", res;
    }
    if (!src.TriangleCount()) return res.error = "the source has no triangles", res;
    const uint32_t nv = dst.VertexCount();
    std::vector<uint32_t> all(src.TriangleCount());
    for (uint32_t t = 0; t < all.size(); ++t) all[t] = t;
    TriangleTree tree;
    tree.Build(src, all);
    const std::vector<V3> sn = VertexNormals(src), tn = VertexNormals(dst);
    V3 lo, hi;
    Bounds(dst, lo, hi);
    const double maxDist = o.distance * Len(hi - lo);
    double sinA = 0, cosA = 1;
    DetSinCos(std::clamp(static_cast<double>(o.angle), 0.0, 180.0) / 360.0, sinA, cosA);

    ResizeWeights(res.weights, nv);
    std::vector<uint8_t> matched(nv, 0);
    std::vector<TriangleTree::Hit> hits(nv);
    std::vector<std::pair<uint16_t, double>> pairs;
    for (uint32_t v = 0; v < nv; ++v) {
        hits[v] = tree.Closest(Pos(dst, v));
        const TriangleTree::Hit& h = hits[v];
        V3 n;
        for (int k = 0; k < 3; ++k) n = n + sn[src.triangles[h.triangle * 3 + k]] * h.bary[k];
        const double l = Len(n);
        const bool faces = l > 0 && Len(tn[v]) > 0 && Dot(n, tn[v]) / l >= cosA;
        if (h.distance <= maxDist && faces) {
            matched[v] = 1;
            ++res.matched;
            pairs.clear();
            for (int k = 0; k < 3; ++k) AppendRow(sw, src.triangles[h.triangle * 3 + k], h.bary[k], pairs);
            WriteRow(pairs, o.maxInfluences, 1e-3, res.weights, v);
        }
    }
    // A target shell with no match at all takes the raw closest point.
    uint32_t shellCount = 0;
    const std::vector<uint32_t> shellOf = Shells(dst, &shellCount);
    std::vector<uint8_t> shellHas(shellCount, 0);
    for (uint32_t v = 0; v < nv; ++v) {
        if (matched[v]) shellHas[shellOf[v]] = 1;
    }
    for (uint32_t sh = 0; sh < shellCount; ++sh) {
        if (!shellHas[sh]) res.fellBack.push_back(sh);
    }
    for (uint32_t v = 0; v < nv; ++v) {
        if (matched[v] || shellHas[shellOf[v]]) continue;
        const TriangleTree::Hit& h = hits[v];
        pairs.clear();
        for (int k = 0; k < 3; ++k) AppendRow(sw, src.triangles[h.triangle * 3 + k], h.bary[k], pairs);
        WriteRow(pairs, o.maxInfluences, 1e-3, res.weights, v);
        matched[v] = 2;
    }
    // The rest: the nearest matched vertex across the edges, then smoothed
    // with the matched ones held (a harmonic fill, as the paper's inpainting).
    const Adjacency adj = MakeAdjacency(dst);
    std::vector<uint32_t> queue;
    std::vector<uint8_t> known(nv, 0);
    for (uint32_t v = 0; v < nv; ++v) {
        if (matched[v]) {
            known[v] = 1;
            queue.push_back(v);
        }
    }
    std::vector<uint32_t> fill;
    for (size_t qi = 0; qi < queue.size(); ++qi) {
        const uint32_t v = queue[qi];
        for (uint32_t i = adj.start[v]; i < adj.start[v + 1]; ++i) {
            const uint32_t u = adj.next[i];
            if (known[u]) continue;
            known[u] = 1;
            for (int k = 0; k < 4; ++k) {
                res.weights.joint[u * 4 + k] = res.weights.joint[v * 4 + k];
                res.weights.weight[u * 4 + k] = res.weights.weight[v * 4 + k];
            }
            queue.push_back(u);
            fill.push_back(u);
        }
    }
    res.inpainted = static_cast<uint32_t>(fill.size());
    std::sort(fill.begin(), fill.end());
    Weights next = res.weights;
    for (int it = 0; it < 30 && !fill.empty(); ++it) {
        for (uint32_t v : fill) {
            const uint32_t deg = adj.start[v + 1] - adj.start[v];
            pairs.clear();
            for (uint32_t i = adj.start[v]; i < adj.start[v + 1]; ++i) AppendRow(res.weights, adj.next[i], 1.0 / deg, pairs);
            WriteRow(pairs, o.maxInfluences, 1e-3, next, v);
        }
        res.weights = next;
    }
    uint32_t loose = 0;
    for (uint32_t v = 0; v < nv; ++v) loose += known[v] ? 0 : 1;
    if (!res.fellBack.empty()) {
        res.notices.push_back(std::to_string(res.fellBack.size())
                              + " target pieces had no vertex near the source facing its way: they took the plain closest point");
    }
    if (res.inpainted) {
        res.notices.push_back(std::to_string(res.inpainted) + " vertices too far from the source or facing away were filled in from their neighbours");
    }
    if (loose) res.notices.push_back(std::to_string(loose) + " vertices are in no triangle and have no joint");
    res.milliseconds = MsSince(t0);
    res.ok = true;
    return res;
}

} // namespace magerie::mesh::bind
