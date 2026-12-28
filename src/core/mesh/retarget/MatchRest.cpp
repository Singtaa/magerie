// The conform's "Match the template's rest pose" (MatchRest.h). The rests
// stay unturned (a joint's bind is its place), so a rest change is a place
// change for the joints and a skinning for the vertices, baked. No clip
// can follow that exactly on a blended skin, so the rig carries none
// (docs/design/3d-rest-vs-bind.md).
#include "mesh/retarget/MatchRest.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh {

namespace {

using retarget::Q4;
using retarget::V3;

V3 Unit(const V3& v) {
    const double n = std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    return n > 1e-12 ? V3{v[0] / n, v[1] / n, v[2] / n} : V3{0, 0, 0};
}

// The shortest turn taking unit `a` onto unit `b`.
Q4 Swing(const V3& a, const V3& b) {
    const double d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    V3 c{a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
    if (d < -0.999999) {
        // Opposite: half a turn about any axis square to `a`.
        c = Unit(std::fabs(a[0]) < 0.9 ? V3{0, -a[2], a[1]} : V3{-a[2], 0, a[0]});
        return Q4{c[0], c[1], c[2], 0};
    }
    Q4 q{c[0], c[1], c[2], 1 + d};
    const double n = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (double& v : q) v /= n;
    return q;
}

V3 Minus(const float* a, const float* b) { return V3{double(a[0]) - b[0], double(a[1]) - b[1], double(a[2]) - b[2]}; }

} // namespace

RestMatch MatchRest(Rig& rig, const std::vector<RestTarget>& targets, const std::vector<retarget::Weights4>& weights, std::vector<V3>& verts) {
    RestMatch out;
    const Rig before = rig;
    const size_t n = rig.joints.size();
    // Each joint's turn from its old rest to its new, and its new place.
    std::vector<Q4> turn(n, Q4{0, 0, 0, 1});
    std::vector<V3> place(n);
    for (size_t j = 0; j < n; ++j) {
        const Joint& joint = before.joints[j];
        const int32_t p = joint.parent;
        if (p >= 0) {
            const size_t q = static_cast<size_t>(p);
            turn[j] = turn[q];
            const V3 off = retarget::Turn(turn[q], Minus(joint.at, before.joints[q].at));
            place[j] = V3{place[q][0] + off[0], place[q][1] + off[1], place[q][2] + off[2]};
        } else {
            place[j] = V3{joint.at[0], joint.at[1], joint.at[2]};
        }
        if (j >= targets.size()) continue;
        const RestTarget& t = targets[j];
        if (t.aim < 0 || static_cast<size_t>(t.aim) >= n) continue;
        const V3 now = Unit(retarget::Turn(turn[j], Minus(before.joints[static_cast<size_t>(t.aim)].at, joint.at)));
        const V3 want = Unit(t.direction);
        if (now == V3{0, 0, 0} || want == V3{0, 0, 0}) continue;
        const Q4 s = Swing(now, want);
        const double degrees = 2 * std::acos(std::min(1.0, std::fabs(s[3]))) * 180 / 3.14159265358979323846;
        if (degrees < 1e-4) continue;
        turn[j] = retarget::Mul(s, turn[j]);
        ++out.joints;
        if (degrees > out.worstTurn) {
            out.worstTurn = degrees;
            out.worstJoint = static_cast<int32_t>(j);
        }
    }
    if (out.joints == 0) return out;

    // The skin: each vertex by its weights, a joint's part of it turned
    // about the old rest place and set down at the new.
    for (size_t v = 0; v < verts.size(); ++v) {
        V3 sum{0, 0, 0};
        double total = 0;
        for (int k = 0; k < 4 && v < weights.size(); ++k) {
            const float w = weights[v].weight[k];
            const size_t j = weights[v].joint[k];
            if (!(w > 0) || j >= n) continue;
            const float* r = before.joints[j].at;
            const V3 moved = retarget::Turn(turn[j], V3{verts[v][0] - r[0], verts[v][1] - r[1], verts[v][2] - r[2]});
            for (size_t c = 0; c < 3; ++c) sum[c] += w * (place[j][c] + moved[c]);
            total += w;
        }
        if (total > 0) verts[v] = V3{sum[0] / total, sum[1] / total, sum[2] / total};
        else ++out.stayed;
    }
    for (size_t j = 0; j < n; ++j) {
        Joint& joint = rig.joints[j];
        for (size_t k = 0; k < 3; ++k) joint.at[k] = static_cast<float>(place[j][k]);
        const Q4 o = retarget::Mul(turn[j], Q4{joint.orient[0], joint.orient[1], joint.orient[2], joint.orient[3]});
        for (size_t k = 0; k < 4; ++k) joint.orient[k] = static_cast<float>(o[k]);
    }

    return out;
}

} // namespace magerie::mesh
