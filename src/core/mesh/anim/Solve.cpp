#include "mesh/anim/Solve.h"

#include "mesh/MeshPrimitives.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh::anim {

namespace {

// Below this a length or a sine counts as none: far under a joint's size in
// metres, far over a double's rounding at that size.
constexpr double kTiny = 1e-12;

Vec3 Add(const Vec3& a, const Vec3& b) { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
Vec3 Sub(const Vec3& a, const Vec3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
Vec3 Scale(const Vec3& a, double s) { return {a[0] * s, a[1] * s, a[2] * s}; }
double Dot(const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
Vec3 Cross(const Vec3& a, const Vec3& b) {
    return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
}
double Length(const Vec3& a) { return std::sqrt(Dot(a, a)); }

// `a` over its length, or false (and `out` untouched) for a length of none.
bool Unit(const Vec3& a, Vec3& out) {
    const double n = Length(a);
    if (!(n > kTiny)) return false;
    out = Scale(a, 1 / n);
    return true;
}

// The part of `v` across the unit `axis`, as a unit, or false when `v` runs
// along it.
bool Across(const Vec3& v, const Vec3& axis, Vec3& out) { return Unit(Sub(v, Scale(axis, Dot(v, axis))), out); }

// A unit across the unit `axis`, the same one every time for a given axis.
Vec3 AnyAcross(const Vec3& axis) {
    const Vec3 pick = std::fabs(axis[0]) < 0.6 ? Vec3{1, 0, 0} : Vec3{0, 1, 0};
    Vec3 out;
    Across(pick, axis, out);
    return out;
}

Quat Mul(const Quat& a, const Quat& b) {
    return {a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
            a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
            a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
            a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]};
}
Quat Conj(const Quat& q) { return {-q[0], -q[1], -q[2], q[3]}; }
Quat Normal(const Quat& q) {
    const double n = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    if (!(n > kTiny)) return {0, 0, 0, 1};
    return {q[0] / n, q[1] / n, q[2] / n, q[3] / n};
}
Vec3 Turn(const Quat& q, const Vec3& v) {
    const Vec3 u{q[0], q[1], q[2]};
    const Vec3 t = Scale(Cross(u, v), 2);
    return Add(Add(v, Scale(t, q[3])), Cross(u, t));
}

// The turn of `angle` degrees about the unit `axis`, through DetSinCos.
Quat AxisDegrees(const Vec3& axis, double degrees) {
    double s, c;
    DetSinCos(degrees / 720.0, s, c);  // half the angle, in turns
    return {axis[0] * s, axis[1] * s, axis[2] * s, c};
}

// Row-major 3x3 of a unit turn.
void Matrix(const Quat& q, double m[3][3]) {
    const double x = q[0], y = q[1], z = q[2], w = q[3];
    m[0][0] = 1 - 2 * (y * y + z * z); m[0][1] = 2 * (x * y - z * w);     m[0][2] = 2 * (x * z + y * w);
    m[1][0] = 2 * (x * y + z * w);     m[1][1] = 1 - 2 * (x * x + z * z); m[1][2] = 2 * (y * z - x * w);
    m[2][0] = 2 * (x * z - y * w);     m[2][1] = 2 * (y * z + x * w);     m[2][2] = 1 - 2 * (x * x + y * y);
}

// The unit turn of a row-major rotation matrix (Shepperd's way: the largest
// of the four terms under the root, so no near-zero divide).
Quat FromMatrix(const double m[3][3]) {
    const double tr = m[0][0] + m[1][1] + m[2][2];
    Quat q;
    if (tr > 0) {
        const double s = std::sqrt(tr + 1) * 2;
        q = {(m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s, s / 4};
    } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
        const double s = std::sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
        q = {s / 4, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s, (m[2][1] - m[1][2]) / s};
    } else if (m[1][1] > m[2][2]) {
        const double s = std::sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
        q = {(m[0][1] + m[1][0]) / s, s / 4, (m[1][2] + m[2][1]) / s, (m[0][2] - m[2][0]) / s};
    } else {
        const double s = std::sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
        q = {(m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, s / 4, (m[1][0] - m[0][1]) / s};
    }
    return Normal(q);
}

// The turn carrying the frame (x, y, x cross y) onto (x2, y2, x2 cross y2),
// each pair unit and square.
Quat FrameToFrame(const Vec3& x, const Vec3& y, const Vec3& x2, const Vec3& y2) {
    const Vec3 z = Cross(x, y), z2 = Cross(x2, y2);
    double m[3][3];
    for (int r = 0; r < 3; ++r)
        for (int c = 0; c < 3; ++c) m[r][c] = x2[r] * x[c] + y2[r] * y[c] + z2[r] * z[c];
    return FromMatrix(m);
}

// The shortest turn carrying the unit `from` onto the unit `to`; half a turn
// about `fallback` (a unit across both) when they point apart.
Quat Arc(const Vec3& from, const Vec3& to, const Vec3& fallback) {
    const double d = Dot(from, to);
    if (d < -1 + 1e-15) return {fallback[0], fallback[1], fallback[2], 0};
    const Vec3 c = Cross(from, to);
    return Normal({c[0], c[1], c[2], 1 + d});
}

// The joint's world place and turn from the local pose, walking up its
// parents (only its own line: no other joint is read).
void WorldOf(const Rig& rig, const std::vector<double>& places, const std::vector<double>& turns, int32_t joint, Vec3& at, Quat& turn) {
    at = {0, 0, 0};
    turn = {0, 0, 0, 1};
    int32_t line[256];
    size_t depth = 0;
    for (int32_t j = joint; j >= 0 && depth < 256; j = rig.joints[static_cast<size_t>(j)].parent) line[depth++] = j;
    while (depth > 0) {
        const size_t j = static_cast<size_t>(line[--depth]);
        const Vec3 place{places[j * 3], places[j * 3 + 1], places[j * 3 + 2]};
        at = Add(at, Turn(turn, place));
        turn = Mul(turn, Quat{turns[j * 4], turns[j * 4 + 1], turns[j * 4 + 2], turns[j * 4 + 3]});
    }
}

// The parent's world turn (none for a root).
Quat ParentTurn(const Rig& rig, const std::vector<double>& places, const std::vector<double>& turns, int32_t joint) {
    Vec3 at;
    Quat turn{0, 0, 0, 1};
    const int32_t parent = rig.joints[static_cast<size_t>(joint)].parent;
    if (parent >= 0) WorldOf(rig, places, turns, parent, at, turn);
    return turn;
}

Quat LocalTurn(const std::vector<double>& turns, int32_t joint) {
    const size_t j = static_cast<size_t>(joint) * 4;
    return {turns[j], turns[j + 1], turns[j + 2], turns[j + 3]};
}

void SetLocalTurn(std::vector<double>& turns, int32_t joint, const Quat& q) {
    const Quat n = Normal(q);
    std::copy(n.begin(), n.end(), turns.begin() + static_cast<ptrdiff_t>(joint) * 4);
}

bool IsAncestor(const Rig& rig, int32_t up, int32_t joint) {
    for (int32_t j = rig.joints[static_cast<size_t>(joint)].parent; j >= 0; j = rig.joints[static_cast<size_t>(j)].parent)
        if (j == up) return true;
    return false;
}

// The local turn held within the joint's limits, seen in its orient frame
// in its rotate order; the turn itself when no channel is past its limit.
// A hinge keeps the turn's twist about its axis (the swing taken out), the
// angle clamped.
Quat Clamped(const Joint& joint, const JointLimits& limits, const Quat& local) {
    const Quat o = Normal({joint.orient[0], joint.orient[1], joint.orient[2], joint.orient[3]});
    const Quat seen = Mul(Mul(Conj(o), local), o);
    if (limits.hinge >= 0 && limits.hinge < 3) {
        const size_t k = static_cast<size_t>(limits.hinge);
        // q and -q are one turn: w >= 0 puts the angle in -180..180.
        const double sign = seen[3] < 0 ? -1.0 : 1.0;
        double angle = 2 * std::atan2(sign * seen[k], sign * seen[3]) * (180 / 3.14159265358979323846);
        const bool swung = std::fabs(seen[(k + 1) % 3]) > 1e-9 || std::fabs(seen[(k + 2) % 3]) > 1e-9;
        const double held = std::min(std::max(angle, limits.min[k]), limits.max[k]);
        if (!swung && held == angle) return local;
        angle = held;
        Vec3 axis{0, 0, 0};
        axis[k] = 1;
        return Mul(Mul(o, AxisDegrees(axis, angle)), Conj(o));
    }
    Vec3 deg = EulerDegrees(seen, joint.rotateOrder);
    bool moved = false;
    for (size_t k = 0; k < 3; ++k) {
        const double v = std::min(std::max(deg[k], limits.min[k]), limits.max[k]);
        if (v != deg[k]) moved = true;
        deg[k] = v;
    }
    if (!moved) return local;
    return Mul(Mul(o, FromEuler(deg, joint.rotateOrder)), Conj(o));
}

// RotateOrder's axes, in MeshRig.h's order: the first turns first.
constexpr int kOrders[6][3] = {{0, 1, 2}, {1, 2, 0}, {2, 0, 1}, {0, 2, 1}, {1, 0, 2}, {2, 1, 0}};

} // namespace

bool LimitsOf(const Joint& joint, JointLimits& out) {
    const JointMotion& m = joint.motion;
    if (!m.Holds()) return false;
    out = JointLimits{};
    for (size_t k = 0; k < 3; ++k) {
        out.min[k] = m.min[k];
        out.max[k] = m.max[k];
    }
    out.hinge = m.kind == MotionKind::Hinge && m.axis < 3 ? static_cast<int8_t>(m.axis) : -1;
    return true;
}

Quat Held(const Joint& joint, const JointLimits& limits, const Quat& local) {
    return Clamped(joint, limits, local);
}

Quat FromEuler(const Vec3& degrees, RotateOrder order) {
    const int* seq = kOrders[static_cast<size_t>(order) < 6 ? static_cast<size_t>(order) : 0];
    Quat q{0, 0, 0, 1};
    for (int k = 0; k < 3; ++k) {
        Vec3 axis{0, 0, 0};
        axis[static_cast<size_t>(seq[k])] = 1;
        q = Mul(AxisDegrees(axis, degrees[static_cast<size_t>(seq[k])]), q);
    }
    return q;
}

Vec3 EulerDegrees(const Quat& q, RotateOrder order) {
    // R = Rk Rj Ri with (i, j, k) the order; an odd order flips the signs
    // of the off-diagonal terms an XYZ read takes.
    const int* seq = kOrders[static_cast<size_t>(order) < 6 ? static_cast<size_t>(order) : 0];
    const int i = seq[0], j = seq[1], k = seq[2];
    const double s = (j - i + 3) % 3 == 1 ? 1 : -1;
    double m[3][3];
    Matrix(Normal(q), m);
    constexpr double kDeg = 180 / 3.14159265358979323846;
    const double sinMid = std::min(1.0, std::max(-1.0, -s * m[k][i]));
    Vec3 out{0, 0, 0};
    out[static_cast<size_t>(j)] = std::asin(sinMid) * kDeg;
    if (std::fabs(sinMid) < 1 - 1e-12) {
        out[static_cast<size_t>(i)] = std::atan2(s * m[k][j], m[k][k]) * kDeg;
        out[static_cast<size_t>(k)] = std::atan2(s * m[j][i], m[i][i]) * kDeg;
    } else {
        // Gimbal: the first and last axes line up; the last takes it all.
        out[static_cast<size_t>(k)] = std::atan2(-s * m[i][j], m[j][j]) * kDeg;
    }
    return out;
}

TwoBone SolveTwoBone(const Vec3& a, const Vec3& b, const Vec3& c, const Vec3& target, const Vec3& pole) {
    TwoBone out;
    out.mid = b;
    out.end = c;
    const double upper = Length(Sub(b, a)), lower = Length(Sub(c, b));
    Vec3 e1;
    if (!(upper > kTiny) || !(lower > kTiny) || !Unit(Sub(b, a), e1)) return out;  // no bones to turn

    // Where the end goes: straight at the target, as far as the bones reach.
    Vec3 aim;
    const double toTarget = Length(Sub(target, a));
    if (!Unit(Sub(target, a), aim) && !Unit(Sub(c, a), aim)) aim = e1;
    const double longest = upper + lower, shortest = std::fabs(upper - lower);
    const double reach = std::min(std::max(toTarget, shortest), longest);
    out.reached = toTarget >= shortest - 1e-9 && toTarget <= longest + 1e-9;

    // The bend goes toward the pole, across the aim; a pole on the aim's line
    // keeps the chain's own bend, and a straight chain picks one.
    Vec3 bend;
    if (!Across(Sub(pole, a), aim, bend) && !Across(Sub(b, a), aim, bend)) bend = AnyAcross(aim);

    // The law of cosines: the middle `along` the aim and `out` toward the bend.
    const double along = reach > kTiny ? (upper * upper - lower * lower + reach * reach) / (2 * reach) : 0;
    const double away = std::sqrt(std::max(0.0, upper * upper - along * along));
    out.mid = Add(a, Add(Scale(aim, along), Scale(bend, away)));
    out.end = Add(a, Scale(aim, reach));

    // The root: the old bend frame (the upper bone, and the way the lower
    // bone turns off it) onto the new. A straight chain turns off toward the
    // side away from the bend, as a bent one does.
    Vec3 x2, y, y2;
    if (!Unit(Sub(out.mid, a), x2)) x2 = aim;
    const Vec3 awayFromBend = Scale(bend, -1);
    if (!Across(Sub(c, b), e1, y) && !Across(awayFromBend, e1, y)) y = AnyAcross(e1);
    if (!Across(Sub(out.end, out.mid), x2, y2) && !Across(awayFromBend, x2, y2)) y2 = AnyAcross(x2);
    out.rootTurn = FrameToFrame(e1, y, x2, y2);

    // The middle: the lower bone, as the root's turn left it, onto the end.
    Vec3 from, to;
    if (Unit(Turn(out.rootTurn, Sub(c, b)), from) && Unit(Sub(out.end, out.mid), to))
        out.midTurn = Arc(from, to, Cross(x2, y2));
    return out;
}

size_t SolveLimbs(const Rig& rig, const IKLimb* limbs, size_t count, std::vector<double>& places, std::vector<double>& turns) {
    const int32_t n = static_cast<int32_t>(rig.joints.size());
    if (places.size() < rig.joints.size() * 3 || turns.size() < rig.joints.size() * 4) return 0;
    size_t solved = 0;
    for (size_t l = 0; l < count; ++l) {
        const IKLimb& limb = limbs[l];
        if (limb.root < 0 || limb.mid < 0 || limb.end < 0 || limb.root >= n || limb.mid >= n || limb.end >= n) continue;
        if (!IsAncestor(rig, limb.root, limb.mid) || !IsAncestor(rig, limb.mid, limb.end)) continue;
        const Vec3 target{limb.target[0], limb.target[1], limb.target[2]};
        const Vec3 pole{limb.pole[0], limb.pole[1], limb.pole[2]};

        Vec3 a, b, c;
        Quat rootWorld, midWorld, unused;
        WorldOf(rig, places, turns, limb.root, a, rootWorld);
        WorldOf(rig, places, turns, limb.mid, b, midWorld);
        WorldOf(rig, places, turns, limb.end, c, unused);
        const TwoBone solve = SolveTwoBone(a, b, c, target, pole);

        // The root's new world turn, back into its parent's frame, held in
        // its limits.
        const Quat rootParent = ParentTurn(rig, places, turns, limb.root);
        Quat rootLocal = Mul(Conj(rootParent), Mul(solve.rootTurn, rootWorld));
        if (limb.rootLimits) rootLocal = Clamped(rig.joints[static_cast<size_t>(limb.root)], *limb.rootLimits, rootLocal);
        SetLocalTurn(turns, limb.root, rootLocal);

        // The middle from where the root put it: its lower bone onto the
        // solved end. Unclamped this is the solve's own middle turn.
        Vec3 b2, c2;
        Quat mid2;
        WorldOf(rig, places, turns, limb.mid, b2, mid2);
        WorldOf(rig, places, turns, limb.end, c2, unused);
        Vec3 from, to, plane;
        Quat midTurn{0, 0, 0, 1};
        if (!Unit(Cross(Sub(solve.mid, a), Sub(solve.end, solve.mid)), plane)) plane = AnyAcross(Sub(c2, b2));
        if (Unit(Sub(c2, b2), from) && Unit(Sub(solve.end, b2), to)) midTurn = Arc(from, to, plane);
        const Quat midParent = ParentTurn(rig, places, turns, limb.mid);
        Quat midLocal = Mul(Conj(midParent), Mul(midTurn, mid2));
        if (limb.midLimits) midLocal = Clamped(rig.joints[static_cast<size_t>(limb.mid)], *limb.midLimits, midLocal);
        SetLocalTurn(turns, limb.mid, midLocal);

        if (limb.orientEnd) {
            const Quat endParent = ParentTurn(rig, places, turns, limb.end);
            const Quat endTurn = Normal({limb.endTurn[0], limb.endTurn[1], limb.endTurn[2], limb.endTurn[3]});
            SetLocalTurn(turns, limb.end, Mul(Conj(endParent), endTurn));
        }
        ++solved;
    }
    return solved;
}

FootRollOut FootRoll(const Rig& rig, const FootRollIn& in) {
    (void)rig;
    FootRollOut out;
    const double* m = in.control;
    const Vec3 heel{in.heel[0], in.heel[1], in.heel[2]};
    const Vec3 ball{in.ballPivot[0], in.ballPivot[1], in.ballPivot[2]};
    const Vec3 tip{in.tip[0], in.tip[1], in.tip[2]};
    const Vec3 ankle{in.ankleAt[0], in.ankleAt[1], in.ankleAt[2]};

    // The foot's frame inside the control's: up +Y, forward heel to tip on
    // the ground, and the side the roll turns about (a positive roll lifts
    // the heel).
    const Vec3 up{0, 1, 0};
    Vec3 forward;
    if (!Across(Sub(tip, heel), up, forward)) forward = {0, 0, 1};
    const Vec3 side = Cross(up, forward);

    // A turn about a pivot: p -> turn p + move.
    struct Rigid {
        Quat turn{0, 0, 0, 1};
        Vec3 move{0, 0, 0};
    };
    auto about = [](const Vec3& pivot, const Vec3& axis, double degrees) {
        Rigid r;
        r.turn = AxisDegrees(axis, degrees);
        r.move = Sub(pivot, Turn(r.turn, pivot));
        return r;
    };
    auto then = [](const Rigid& outer, const Rigid& inner) {  // inner first
        Rigid r;
        r.turn = Mul(outer.turn, inner.turn);
        r.move = Add(Turn(outer.turn, inner.move), outer.move);
        return r;
    };

    // The reverse foot (rock > heel > tip > ball > ankle, and the toes under
    // the tip, not the ball): over the ball the toes stay down.
    const double ballAngle = std::max(0.0, in.ballAngle);
    const Rigid rock = about(heel, forward, -in.rock);
    const Rigid onHeel = about(heel, side, std::min(in.roll, 0.0));
    const Rigid onTip = about(tip, side, std::max(0.0, in.roll - ballAngle));
    const Rigid onBall = about(ball, side, std::min(std::max(in.roll, 0.0), ballAngle));
    const Rigid tap = about(ball, side, -in.toeTap);
    const Rigid toes = then(rock, then(onHeel, onTip));
    const Rigid foot = then(toes, onBall);
    const Rigid toe = then(toes, tap);

    // Into the world through the control: its turn (unit, from its matrix)
    // and place.
    double r[3][3];
    for (int row = 0; row < 3; ++row)
        for (int col = 0; col < 3; ++col) r[row][col] = m[col * 4 + row];
    const Quat control = FromMatrix(r);
    const Vec3 at = Add(Turn(control, Add(Turn(foot.turn, ankle), foot.move)), Vec3{m[12], m[13], m[14]});
    const Quat ankleTurn = Normal(Mul(control, foot.turn));
    double w[3][3];
    Matrix(ankleTurn, w);
    for (int row = 0; row < 3; ++row)
        for (int col = 0; col < 3; ++col) out.ankle[col * 4 + row] = w[row][col];
    out.ankle[3] = out.ankle[7] = out.ankle[11] = 0;
    out.ankle[12] = at[0];
    out.ankle[13] = at[1];
    out.ankle[14] = at[2];
    out.ankle[15] = 1;
    const Quat ballLocal = Normal(Mul(Conj(foot.turn), toe.turn));
    std::copy(ballLocal.begin(), ballLocal.end(), out.ballTurn);
    return out;
}

} // namespace magerie::mesh::anim
