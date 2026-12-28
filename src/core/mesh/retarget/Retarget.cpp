#include "mesh/retarget/Retarget.h"

#include "mesh/MeshPrimitives.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh::retarget {

namespace {

V3 Add(const V3& a, const V3& b) { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
V3 Sub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
V3 Scale(const V3& a, double s) { return {a[0] * s, a[1] * s, a[2] * s}; }
double Dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 Cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
double Length(const V3& a) { return std::sqrt(Dot(a, a)); }
V3 Lerp(const V3& a, const V3& b, double t) { return Add(a, Scale(Sub(b, a), t)); }
V3 MirrorPoint(const V3& p, double middle) { return {2 * middle - p[0], p[1], p[2]}; }

V3 Rotate(const Q4& q, const V3& v) {
    const V3 u{q[0], q[1], q[2]};
    const V3 t = Scale(Cross(u, v), 2);
    return Add(Add(v, Scale(t, q[3])), Cross(u, t));
}

// A point's distance to the segment a..b.
// A twist joint (a leaf on its parent's bone) takes the half of the parent's
// bone nearer it, from `start` to `end`, and the parent keeps the other half.
void SplitTwistBones(const std::vector<int32_t>& parents, const std::vector<bool>& twist, const std::vector<V3>& places,
                     std::vector<V3>& start, std::vector<V3>& end) {
    for (size_t j = 0; j < twist.size() && j < parents.size(); ++j) {
        const int32_t parent = parents[j];
        if (!twist[j] || parent < 0) continue;
        const size_t p = static_cast<size_t>(parent);
        const V3 a = places[p], b = end[p];
        const V3 ab{b[0] - a[0], b[1] - a[1], b[2] - a[2]};
        const double length2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
        if (!(length2 > 1e-18)) continue;
        const double u = ((places[j][0] - a[0]) * ab[0] + (places[j][1] - a[1]) * ab[1] + (places[j][2] - a[2]) * ab[2]) / length2;
        const V3 mid{(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2};
        if (u < 0.5) {
            start[j] = a;
            end[j] = mid;
            start[p] = mid;
        } else {
            start[j] = mid;
            end[j] = b;
            end[p] = mid;
        }
    }
}

double SegmentDistance(const V3& p, const V3& a, const V3& b) {
    const V3 ab = Sub(b, a);
    const double l2 = Dot(ab, ab);
    double t = l2 > 0 ? Dot(Sub(p, a), ab) / l2 : 0;
    t = std::min(1.0, std::max(0.0, t));
    return Length(Sub(p, Add(a, Scale(ab, t))));
}

// The rotation whose columns put the frame (x, y, z) in place: Shepperd's
// method on the matrix, the largest pivot first.
Q4 FromFrame(const V3& x, const V3& y, const V3& z) {
    const double m00 = x[0], m11 = y[1], m22 = z[2];
    const double tr = m00 + m11 + m22;
    Q4 q;
    if (tr > 0) {
        const double s = std::sqrt(tr + 1) * 2;
        q = {(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4};
    } else if (m00 > m11 && m00 > m22) {
        const double s = std::sqrt(1 + m00 - m11 - m22) * 2;
        q = {s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s};
    } else if (m11 > m22) {
        const double s = std::sqrt(1 + m11 - m00 - m22) * 2;
        q = {(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s};
    } else {
        const double s = std::sqrt(1 + m22 - m00 - m11) * 2;
        q = {(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s};
    }
    const double n = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (double& c : q) c /= n;
    if (q[3] < 0) for (double& c : q) c = -c;
    return q;
}

} // namespace

Q4 Mul(const Q4& a, const Q4& b) {
    return {a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
            a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
            a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
            a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]};
}

Q4 Conj(const Q4& q) { return {-q[0], -q[1], -q[2], q[3]}; }

Q4 MirrorX(const Q4& q) { return {q[0], -q[1], -q[2], q[3]}; }

// A vector turned by a unit quaternion.
V3 Turn(const Q4& q, const V3& v) {
    const Q4 p{v[0], v[1], v[2], 0};
    const Q4 r = Mul(Mul(q, p), Conj(q));
    return V3{r[0], r[1], r[2]};
}

// The rotation of a column-major world matrix with no scale, as a quaternion.
Q4 TurnOf(const double* m) {
    const double xx = m[0], yx = m[1], zx = m[2], xy = m[4], yy = m[5], zy = m[6], xz = m[8], yz = m[9], zz = m[10];
    Q4 q;
    const double trace = xx + yy + zz;
    if (trace > 0) {
        const double s = std::sqrt(trace + 1) * 2;
        q = {(zy - yz) / s, (xz - zx) / s, (yx - xy) / s, s / 4};
    } else if (xx > yy && xx > zz) {
        const double s = std::sqrt(1 + xx - yy - zz) * 2;
        q = {s / 4, (xy + yx) / s, (xz + zx) / s, (zy - yz) / s};
    } else if (yy > zz) {
        const double s = std::sqrt(1 + yy - xx - zz) * 2;
        q = {(xy + yx) / s, s / 4, (yz + zy) / s, (xz - zx) / s};
    } else {
        const double s = std::sqrt(1 + zz - xx - yy) * 2;
        q = {(xz + zx) / s, (yz + zy) / s, s / 4, (yx - xy) / s};
    }
    const double n = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (double& c : q) c /= n;
    return q;
}

Q4 FromEulerDegrees(const V3& degrees, uint8_t order) {
    // RotateOrder's names, in MeshRig.h's order: the first letter turns first.
    static const int kOrders[6][3] = {{0, 1, 2}, {1, 2, 0}, {2, 0, 1}, {0, 2, 1}, {1, 0, 2}, {2, 1, 0}};
    const int* seq = kOrders[order < 6 ? order : 0];
    Q4 q{0, 0, 0, 1};
    for (int k = 0; k < 3; ++k) {
        const int axis = seq[k];
        double s, c;
        DetSinCos(degrees[static_cast<size_t>(axis)] / 720.0, s, c);  // half the angle, in turns
        Q4 step{0, 0, 0, c};
        step[static_cast<size_t>(axis)] = s;
        q = Mul(step, q);
    }
    return q;
}

bool Fit(const std::vector<TemplateJoint>& joints, const std::vector<SourceJoint>& source,
         const std::vector<MapEntry>& map, const FitOptions& options, std::vector<V3>& places,
         FitReport& report, std::string& error) {
    const size_t n = joints.size();
    report = FitReport{};
    places.assign(n, V3{0, 0, 0});
    std::vector<bool> mapped(n, false);
    for (size_t j = 0; j < n; ++j) {
        const MapEntry& e = map[j];
        if (e.a < 0) continue;
        const V3& a = source[static_cast<size_t>(e.a)].at;
        places[j] = e.b >= 0 ? Lerp(a, source[static_cast<size_t>(e.b)].at, e.t) : a;
        mapped[j] = true;
        ++report.mapped;
    }
    // The template's scale and offset on this body, by least squares over
    // the mapped joints (no turn: both face +Z).
    V3 pc{0, 0, 0}, qc{0, 0, 0};
    for (size_t j = 0; j < n; ++j) {
        if (!mapped[j]) continue;
        pc = Add(pc, places[j]);
        qc = Add(qc, joints[j].at);
    }
    if (report.mapped < 2) {
        error = "conformSkeleton: the map places " + std::to_string(report.mapped) + " joints; it needs at least two to size the template";
        return false;
    }
    pc = Scale(pc, 1.0 / report.mapped);
    qc = Scale(qc, 1.0 / report.mapped);
    double num = 0, den = 0;
    for (size_t j = 0; j < n; ++j) {
        if (!mapped[j]) continue;
        num += Dot(Sub(places[j], pc), Sub(joints[j].at, qc));
        den += Dot(Sub(joints[j].at, qc), Sub(joints[j].at, qc));
    }
    const double s = den > 0 ? num / den : 0;
    if (!(s > 1e-9) || !std::isfinite(s)) {
        error = "conformSkeleton: the mapped joints have no size to fit the template to";
        return false;
    }
    report.scale = s;
    const auto global = [&](const V3& q) { return Add(pc, Scale(Sub(q, qc), s)); };

    // Children, to find a mapped joint further down a chain.
    std::vector<std::vector<int32_t>> children(n);
    for (size_t j = 0; j < n; ++j) {
        if (joints[j].parent >= 0) children[static_cast<size_t>(joints[j].parent)].push_back(static_cast<int32_t>(j));
    }
    // The nearest mapped joint below j, breadth first, the listed order
    // breaking ties.
    const auto mappedBelow = [&](size_t j) -> int32_t {
        std::vector<int32_t> frontier = children[j];
        while (!frontier.empty()) {
            for (int32_t c : frontier) if (mapped[static_cast<size_t>(c)]) return c;
            std::vector<int32_t> next;
            for (int32_t c : frontier) for (int32_t g : children[static_cast<size_t>(c)]) next.push_back(g);
            frontier = std::move(next);
        }
        return -1;
    };
    std::vector<bool> placed = mapped;
    for (size_t j = 0; j < n; ++j) {
        if (placed[j]) continue;
        int32_t up = joints[j].parent;
        while (up >= 0 && !mapped[static_cast<size_t>(up)]) up = joints[static_cast<size_t>(up)].parent;
        const int32_t down = mappedBelow(j);
        const int32_t parent = joints[j].parent;
        if (up >= 0 && down >= 0) {
            // Between two mapped joints: along the line between them as far
            // as the template has it, its offset from that line scaled.
            const V3 qa = joints[static_cast<size_t>(up)].at, qd = joints[static_cast<size_t>(down)].at;
            const V3 pa = places[static_cast<size_t>(up)], pd = places[static_cast<size_t>(down)];
            const V3 axis = Sub(qd, qa);
            const double l2 = Dot(axis, axis);
            const double t = l2 > 0 ? Dot(Sub(joints[j].at, qa), axis) / l2 : 0;
            const V3 off = Sub(Sub(joints[j].at, qa), Scale(axis, t));
            const double local = l2 > 0 ? Length(Sub(pd, pa)) / std::sqrt(l2) : s;
            places[j] = Add(Lerp(pa, pd, t), Scale(off, local));
            ++report.proportional;
        } else if (parent >= 0) {
            // Past the last mapped joint: off the parent, at the scale of
            // the parent's own bone when both its ends are placed.
            const size_t p = static_cast<size_t>(parent);
            double local = s;
            const int32_t gp = joints[p].parent;
            if (gp >= 0) {
                const double tl = Length(Sub(joints[p].at, joints[static_cast<size_t>(gp)].at));
                const double bl = Length(Sub(places[p], places[static_cast<size_t>(gp)]));
                if (tl > 1e-9 && bl > 0) local = std::min(2 * s, std::max(0.5 * s, bl / tl));
            }
            places[j] = Add(places[p], Scale(Sub(joints[j].at, joints[p].at), local));
            ++report.extrapolated;
        } else {
            places[j] = global(joints[j].at);
            ++report.extrapolated;
        }
        placed[j] = true;
    }

    // On the middle: a joint with no side whose ancestors have none either.
    // A sideless joint under a side (a shield socket on the left forearm)
    // stays where the fit put it.
    std::vector<bool> centre(n, false);
    for (size_t j = 0; j < n; ++j) {
        const int32_t p = joints[j].parent;
        centre[j] = joints[j].side == 0 && (p < 0 || centre[static_cast<size_t>(p)]);
    }
    // The middle: the mean x of the mapped centre joints (the spine and head
    // say where the body's middle is better than a limb posed off true),
    // else of every centre joint and each pair's midpoint.
    double sum = 0;
    uint32_t count = 0;
    for (size_t j = 0; j < n; ++j) {
        if (centre[j] && mapped[j]) {
            sum += places[j][0];
            ++count;
        }
    }
    for (size_t j = 0; j < n && count == 0; ++j) {
        if (centre[j]) {
            sum += places[j][0];
            ++count;
        } else if (joints[j].side > 0 && joints[j].twin >= 0) {
            sum += (places[j][0] + places[static_cast<size_t>(joints[j].twin)][0]) / 2;
            ++count;
        }
    }
    report.middle = std::isfinite(options.middle) ? options.middle : count ? sum / count : 0;
    if (options.symmetric) {
        for (size_t j = 0; j < n; ++j) {
            if (centre[j]) {
                places[j][0] = report.middle;
            } else if (joints[j].side > 0 && joints[j].twin >= 0) {
                const size_t r = static_cast<size_t>(joints[j].twin);
                const V3 seen = MirrorPoint(places[r], report.middle);
                const double off = Length(Sub(places[j], seen));
                if (off > report.worstAsymmetry) {
                    report.worstAsymmetry = off;
                    report.worstPair = static_cast<int32_t>(j);
                }
                places[j] = Lerp(places[j], seen, 0.5);
                places[r] = MirrorPoint(places[j], report.middle);
                ++report.pairs;
            }
        }
    }
    return true;
}

std::vector<Q4> Orients(const std::vector<TemplateJoint>& joints, const std::vector<V3>& places) {
    const size_t n = joints.size();
    std::vector<Q4> out(n, Q4{0, 0, 0, 1});
    for (size_t j = 0; j < n; ++j) {
        const OrientRule& rule = joints[j].orient;
        const int32_t parent = joints[j].parent;
        const Q4 inherited = parent >= 0 ? out[static_cast<size_t>(parent)] : Q4{0, 0, 0, 1};
        V3 aim{0, 0, 0};
        if (rule.aimJoint >= 0 && static_cast<size_t>(rule.aimJoint) < n) aim = Sub(places[static_cast<size_t>(rule.aimJoint)], places[j]);
        else if (rule.hasAimDir) aim = rule.aimDir;
        // A right joint's world directions are its left twin's mirrored.
        V3 up = rule.up;
        if (rule.aimJoint < 0 && rule.hasAimDir && joints[j].side < 0) aim[0] = -aim[0];
        if (joints[j].side < 0) up[0] = -up[0];
        const double al = Length(aim);
        if (!(al > 1e-9)) {
            out[j] = inherited;
            continue;
        }
        const V3 primary = Scale(aim, 1 / al);
        V3 secondary = Sub(up, Scale(primary, Dot(up, primary)));
        double sl = Length(secondary);
        if (!(sl > 1e-6)) {
            // Up along the aim: lean toward the axis the aim is least along.
            const V3 world[3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
            int pick = 0;
            for (int k = 1; k < 3; ++k) if (std::fabs(primary[static_cast<size_t>(k)]) < std::fabs(primary[static_cast<size_t>(pick)])) pick = k;
            secondary = Sub(world[pick], Scale(primary, primary[static_cast<size_t>(pick)]));
            sl = Length(secondary);
        }
        secondary = Scale(secondary, 1 / sl);
        // The frame's columns: the primary and secondary axes where the rule
        // puts them, the third their cross product in a right-handed frame.
        V3 col[3] = {{0, 0, 0}, {0, 0, 0}, {0, 0, 0}};
        const int pa = rule.primary / 2, sa = rule.secondary / 2;
        col[pa] = Scale(primary, rule.primary % 2 ? -1 : 1);
        col[sa] = Scale(secondary, rule.secondary % 2 ? -1 : 1);
        const int ta = 3 - pa - sa;
        col[ta] = Cross(col[(ta + 1) % 3], col[(ta + 2) % 3]);
        out[j] = FromFrame(col[0], col[1], col[2]);
    }
    return out;
}

std::vector<Weights4> Transfer(const std::vector<float>& positions, const std::vector<Weights4>& weights,
                               const std::vector<SourceJoint>& source, const std::vector<TemplateJoint>& joints,
                               const std::vector<V3>& places, const std::vector<MapEntry>& map, TransferReport& report) {
    report = TransferReport{};
    const size_t ns = source.size(), nt = joints.size();
    // Each source joint's new joints.
    std::vector<std::vector<int32_t>> heirs(ns);
    for (size_t j = 0; j < nt; ++j) {
        const int32_t from = map[j].weightsFrom;
        if (from >= 0 && static_cast<size_t>(from) < ns) heirs[static_cast<size_t>(from)].push_back(static_cast<int32_t>(j));
        for (int32_t also : map[j].alsoWeights) {
            if (also >= 0 && static_cast<size_t>(also) < ns && also != from) heirs[static_cast<size_t>(also)].push_back(static_cast<int32_t>(j));
        }
    }
    for (size_t o = 0; o < ns; ++o) {
        if (!heirs[o].empty()) continue;
        int32_t up = source[o].parent;
        while (up >= 0 && heirs[static_cast<size_t>(up)].empty()) up = source[static_cast<size_t>(up)].parent;
        // Parents come first, so an ancestor's list is final by now, its own
        // inherited list included.
        if (up >= 0) {
            heirs[o] = heirs[static_cast<size_t>(up)];
            report.viaAncestor.push_back(static_cast<int32_t>(o));
        }
    }
    // A new joint's bone: its place to its aim joint's, or its point.
    std::vector<V3> boneStart(places.begin(), places.begin() + static_cast<ptrdiff_t>(nt)), boneEnd(nt);
    for (size_t j = 0; j < nt; ++j) {
        const int32_t aim = joints[j].orient.aimJoint;
        boneEnd[j] = aim >= 0 && static_cast<size_t>(aim) < nt ? places[static_cast<size_t>(aim)] : places[j];
    }
    std::vector<int32_t> parents(nt);
    std::vector<bool> twist(nt);
    for (size_t j = 0; j < nt; ++j) {
        parents[j] = joints[j].parent;
        twist[j] = joints[j].twist;
    }
    SplitTwistBones(parents, twist, places, boneStart, boneEnd);
    // The first source joint that fed each new joint, and whether another did.
    std::vector<int32_t> firstFrom(nt, -1);
    std::vector<bool> several(nt, false);
    std::vector<bool> splitSeen(ns, false), used(ns, false);
    std::vector<double> took(nt, 0);
    const size_t nv = weights.size();
    report.vertices = static_cast<uint32_t>(nv);
    std::vector<Weights4> out(nv);
    for (size_t v = 0; v < nv; ++v) {
        const V3 p{positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]};
        double total = 0, kept = 0;
        std::vector<std::pair<int32_t, double>> pairs;
        for (int k = 0; k < 4; ++k) {
            const double w = weights[v].weight[k];
            const uint16_t o = weights[v].joint[k];
            if (!(w > 0) || o >= ns) continue;
            total += w;
            used[o] = true;
            const std::vector<int32_t>& to = heirs[o];
            if (to.empty()) continue;
            kept += w;
            if (to.size() == 1) {
                pairs.emplace_back(to[0], w);
                continue;
            }
            if (!splitSeen[o]) {
                splitSeen[o] = true;
                ++report.split;
            }
            // Across several: by nearness to each bone, the nearest at 1 and
            // a bone twice as far at 1/16.
            std::vector<double> d(to.size());
            double nearest = 1e300;
            for (size_t i = 0; i < to.size(); ++i) {
                d[i] = SegmentDistance(p, boneStart[static_cast<size_t>(to[i])], boneEnd[static_cast<size_t>(to[i])]);
                nearest = std::min(nearest, d[i]);
            }
            std::vector<double> f(to.size());
            double fs = 0;
            for (size_t i = 0; i < to.size(); ++i) {
                const double r = d[i] > 1e-12 ? nearest / d[i] : 1;
                f[i] = r * r * r * r;
                if (f[i] < 0.01) f[i] = 0;
                fs += f[i];
            }
            for (size_t i = 0; i < to.size(); ++i) if (f[i] > 0) pairs.emplace_back(to[i], w * f[i] / fs);
        }
        if (total < 0.99) ++report.underWeightedBefore;
        // Sum a joint named twice, keep the heaviest four, normalise.
        std::sort(pairs.begin(), pairs.end());
        std::vector<std::pair<int32_t, double>> merged;
        for (const auto& pr : pairs) {
            if (!merged.empty() && merged.back().first == pr.first) merged.back().second += pr.second;
            else merged.push_back(pr);
        }
        std::stable_sort(merged.begin(), merged.end(), [](const auto& a, const auto& b) { return a.second > b.second; });
        if (merged.size() > 4) merged.resize(4);
        double sum = 0;
        for (const auto& pr : merged) sum += pr.second;
        const bool lostSome = total > 0 && (total - kept) > 0.01 * total;
        if (lostSome) ++report.lost;
        if (!(sum > 0)) ++report.unweighted;
        if ((lostSome || !(sum > 0)) && report.lostVertices.size() < 16) report.lostVertices.push_back(static_cast<int32_t>(v));
        for (size_t i = 0; i < merged.size() && sum > 0; ++i) {
            out[v].joint[i] = static_cast<uint16_t>(merged[i].first);
            out[v].weight[i] = static_cast<float>(merged[i].second / sum);
            took[static_cast<size_t>(merged[i].first)] += merged[i].second;
        }
        for (int k = 0; k < 4; ++k) {
            const uint16_t o = weights[v].joint[k];
            if (!(weights[v].weight[k] > 0) || o >= ns) continue;
            for (int32_t to : heirs[o]) {
                int32_t& first = firstFrom[static_cast<size_t>(to)];
                if (first == -1) first = o;
                else if (first != o) several[static_cast<size_t>(to)] = true;
            }
        }
    }
    for (size_t j = 0; j < nt; ++j) {
        if (several[j]) ++report.merged;
        if (!(took[j] > 0)) report.empty.push_back(static_cast<int32_t>(j));
    }
    for (size_t o = 0; o < ns; ++o) if (used[o] && heirs[o].empty()) report.orphaned.push_back(static_cast<int32_t>(o));
    return out;
}

RestFaults CheckRest(const Body& body, const std::vector<bool>* shown) {
    RestFaults f;
    const std::vector<float>& rest = *body.rest;
    const size_t nv = body.weights->size(), nj = body.joints.size();
    const double margin = 0.01 * body.height;
    // A joint's bone: to its first child, or its point.
    std::vector<V3> end(body.joints);
    std::vector<bool> hasChild(nj, false);
    for (size_t j = 0; j < nj; ++j) {
        const int32_t p = body.parents[j];
        if (p >= 0 && !hasChild[static_cast<size_t>(p)]) {
            hasChild[static_cast<size_t>(p)] = true;
            end[static_cast<size_t>(p)] = body.joints[j];
        }
    }
    std::vector<V3> start(body.joints);
    SplitTwistBones(body.parents, body.twist, body.joints, start, end);
    // A joint with no child and no twist share (a helper on a limb, a body
    // bone kept because it moves) is a point, and the skin it weights lies
    // along its parent's bone: that bone counts as its own too.
    const auto distance = [&](const V3& p, uint16_t j) {
        double d = SegmentDistance(p, start[j], end[j]);
        const int32_t parent = body.parents[j];
        if (!hasChild[j] && !body.twist[j] && parent >= 0) d = std::min(d, SegmentDistance(p, start[static_cast<size_t>(parent)], end[static_cast<size_t>(parent)]));
        return d;
    };
    // Near in the tree: a twist joint stands for its limb, and a joint one
    // or two steps from another (parent, grandparent, child, grandchild,
    // sibling) blends with it as any skin does at a shoulder or a hip, however
    // short the bone between (as with chest weight on the shoulder).
    const auto limb = [&](int32_t j) { return j >= 0 && body.twist[static_cast<size_t>(j)] ? body.parents[static_cast<size_t>(j)] : j; };
    const auto up = [&](int32_t j) { return j >= 0 ? limb(body.parents[static_cast<size_t>(j)]) : -1; };
    const auto near = [&](int32_t a, int32_t b) {
        a = limb(a);
        b = limb(b);
        return a == b || up(a) == b || up(b) == a || (up(a) >= 0 && (up(up(a)) == b || up(a) == up(b))) || (up(b) >= 0 && up(up(b)) == a);
    };
    for (size_t v = 0; v < nv; ++v) {
        if (shown && (v >= shown->size() || !(*shown)[v])) continue;
        const Weights4& w = (*body.weights)[v];
        const V3 p{rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2]};
        double sum = 0, nearest = 1e300;
        int32_t nearestJoint = -1;
        for (int k = 0; k < 4; ++k) {
            if (!(w.weight[k] > 0) || w.joint[k] >= nj) continue;
            sum += w.weight[k];
            const double d = distance(p, w.joint[k]);
            if (d < nearest) {
                nearest = d;
                nearestJoint = w.joint[k];
            }
        }
        bool fault = false;
        if (!(sum > 0)) {
            ++f.unweighted;
            fault = true;
        } else if (sum < 0.99) {
            ++f.underWeighted;
            fault = true;
        }
        const int vside = p[0] > body.middle + margin ? 1 : p[0] < body.middle - margin ? -1 : 0;
        bool cross = false, pastBone = false;
        for (int k = 0; k < 4; ++k) {
            if (!(w.weight[k] > 0.05) || w.joint[k] >= nj) continue;
            const int js = body.sides[w.joint[k]];
            if (vside != 0 && js != 0 && js != vside) cross = true;
            if (!near(w.joint[k], nearestJoint) && distance(p, w.joint[k]) > std::max(3 * nearest, 0.08 * body.height)) pastBone = true;
        }
        if (cross) ++f.crossSide;
        if (pastBone) ++f.pastBone;
        if ((fault || cross || pastBone) && f.sample.size() < 16) f.sample.push_back(static_cast<int32_t>(v));
    }
    return f;
}

PoseFaults CheckPose(const Body& body, const std::vector<float>& posed, const std::vector<Q4>& turns,
                     const std::vector<bool>* shown, double floor) {
    PoseFaults f;
    const std::vector<float>& rest = *body.rest;
    const size_t nv = rest.size() / 3;
    std::vector<uint8_t>& bad = f.kinds;
    bad.assign(nv, 0);
    const auto counts = [&](uint32_t v) { return !shown || (v < shown->size() && (*shown)[v]); };
    const double past = 1 + std::max(0.0, floor);
    const auto at = [](const std::vector<float>& a, size_t v) { return V3{a[v * 3], a[v * 3 + 1], a[v * 3 + 2]}; };
    // Triangles: the posed normal against the rest normal turned by the
    // triangle's heaviest joint.
    const std::vector<uint32_t>& tris = *body.triangles;
    for (size_t t = 0; t + 2 < tris.size(); t += 3) {
        const uint32_t a = tris[t], b = tris[t + 1], c = tris[t + 2];
        const V3 rn = Cross(Sub(at(rest, b), at(rest, a)), Sub(at(rest, c), at(rest, a)));
        const V3 pn = Cross(Sub(at(posed, b), at(posed, a)), Sub(at(posed, c), at(posed, a)));
        if (!(Length(rn) > 1e-12) || !counts(a) || !counts(b) || !counts(c)) continue;
        double best = -1;
        uint16_t joint = 0;
        for (uint32_t v : {a, b, c}) {
            const Weights4& w = (*body.weights)[v];
            if (w.weight[0] > best) {
                best = w.weight[0];
                joint = w.joint[0];
            }
        }
        const V3 expected = joint < turns.size() ? Rotate(turns[joint], rn) : rn;
        // Turned over: the normals' cosine under -floor (floor 0: any way over).
        const double across = Length(expected) * Length(pn);
        if (across > 0 ? Dot(expected, pn) < -std::min(1.0, std::max(0.0, floor)) * across : Dot(expected, pn) < 0) {
            ++f.flipped;
            bad[a] |= kFaultFlipped;
            bad[b] |= kFaultFlipped;
            bad[c] |= kFaultFlipped;
        }
    }
    // Edges: stretch and crush; neighbours for the spike test.
    const std::vector<uint32_t>& edges = *body.edges;
    std::vector<V3> restSum(nv, V3{0, 0, 0}), posedSum(nv, V3{0, 0, 0});
    std::vector<uint32_t> degree(nv, 0);
    for (size_t e = 0; e + 1 < edges.size(); e += 2) {
        const uint32_t a = edges[e], b = edges[e + 1];
        const double rl = Length(Sub(at(rest, a), at(rest, b)));
        const double pl = Length(Sub(at(posed, a), at(posed, b)));
        // An edge under a quarter of a percent of the height at rest (a sliver
        // at a seam) stretches many times over by moving a few millimetres:
        // not a weight fault (measured: 2.3 mm at 8.5x).
        if (rl > 0.0025 * body.height && counts(a) && counts(b)) {
            const double r = pl / rl;
            f.worstStretch = std::max(f.worstStretch, r);
            f.worstCrush = std::min(f.worstCrush, r);
            if (r > 1.6 * past) {
                ++f.stretched;
                bad[a] |= kFaultStretched;
                bad[b] |= kFaultStretched;
            } else if (r < 0.4 / past) {
                ++f.crushed;
                bad[a] |= kFaultCrushed;
                bad[b] |= kFaultCrushed;
            }
        }
        restSum[a] = Add(restSum[a], at(rest, b));
        restSum[b] = Add(restSum[b], at(rest, a));
        posedSum[a] = Add(posedSum[a], at(posed, b));
        posedSum[b] = Add(posedSum[b], at(posed, a));
        ++degree[a];
        ++degree[b];
    }
    for (size_t v = 0; v < nv; ++v) {
        if (!degree[v] || !counts(static_cast<uint32_t>(v))) continue;
        const double rd = Length(Sub(at(rest, v), Scale(restSum[v], 1.0 / degree[v])));
        const double pd = Length(Sub(at(posed, v), Scale(posedSum[v], 1.0 / degree[v])));
        if (pd > (3 * rd + 0.01 * body.height) * past) {
            ++f.spikes;
            bad[v] |= kFaultSpike;
        }
    }
    for (size_t v = 0; v < nv; ++v) if (bad[v]) f.vertices.push_back(static_cast<int32_t>(v));
    f.sample.assign(f.vertices.begin(), f.vertices.begin() + static_cast<std::ptrdiff_t>(std::min<size_t>(16, f.vertices.size())));
    return f;
}

} // namespace magerie::mesh::retarget
