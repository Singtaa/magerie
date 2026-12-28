#include "mesh/anim/Pose.h"

#include "json/Json.h"
#include "mesh/anim/Keys.h"
#include "mesh/anim/Solve.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/retarget/Retarget.h"

#include <algorithm>
#include <cmath>
#include <unordered_map>

namespace magerie::mesh::anim {

namespace {

constexpr double kRestTurn = 1e-7;    // |x|, |y|, |z| under this (w then about 1): no turn
constexpr double kRestMove = 1e-7;    // metres

bool AtRest(const JointPose& p) {
    return std::fabs(p.turn[0]) < kRestTurn && std::fabs(p.turn[1]) < kRestTurn && std::fabs(p.turn[2]) < kRestTurn && std::fabs(p.move[0]) < kRestMove &&
           std::fabs(p.move[1]) < kRestMove && std::fabs(p.move[2]) < kRestMove;
}

bool Same(const std::vector<JointPose>& a, const std::vector<JointPose>& b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i) {
        if (a[i].joint != b[i].joint) return false;
        for (int k = 0; k < 4; ++k) if (a[i].turn[k] != b[i].turn[k]) return false;
        for (int k = 0; k < 3; ++k) if (a[i].move[k] != b[i].move[k]) return false;
    }
    return true;
}

// A joint named by id or name, its index or -1.
int32_t JointOf(const Rig& rig, const json::Value& v) {
    if (v.IsNumber()) {
        const double id = v.AsNumber();
        return id >= 1 && id <= 4294967295.0 && id == std::floor(id) ? rig.IndexOfJoint(static_cast<uint32_t>(id)) : -1;
    }
    return v.IsString() ? rig.JointIndex(v.AsString()) : -1;
}

std::string Named(const json::Value& v) {
    if (v.IsString()) return v.AsString();
    if (v.IsNumber()) return std::to_string(static_cast<long long>(v.AsNumber()));
    return "?";
}

bool Numbers(const json::Value* v, size_t count, float* out) {
    if (!v->IsArray() || v->AsArray().size() != count) return false;
    for (size_t i = 0; i < count; ++i) {
        const json::Value& c = v->AsArray()[i];
        if (!c.IsNumber() || !std::isfinite(c.AsNumber())) return false;
        out[i] = static_cast<float>(c.AsNumber());
    }
    return true;
}

using controls::Control;
using controls::Kind;
using retarget::Q4;
using retarget::V3;

V3 Sub(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
V3 Add(const V3& a, const V3& b) { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
V3 Scale(const V3& a, double k) { return {a[0] * k, a[1] * k, a[2] * k}; }
double Dot(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
double Length(const V3& a) { return std::sqrt(Dot(a, a)); }
V3 At(const Joint& j) { return {j.at[0], j.at[1], j.at[2]}; }
V3 PlaceOf(const std::vector<double>& places, int32_t j) {
    const size_t k = static_cast<size_t>(j) * 3;
    return {places[k], places[k + 1], places[k + 2]};
}
Q4 TurnAt(const std::vector<double>& turns, int32_t j) {
    const size_t k = static_cast<size_t>(j) * 4;
    return {turns[k], turns[k + 1], turns[k + 2], turns[k + 3]};
}
Q4 Unit(Q4 q) {
    const double n = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    if (!(n > 0)) return {0, 0, 0, 1};
    for (double& c : q) c /= n;
    return q;
}
void PutTurn(std::vector<double>& turns, int32_t j, const Q4& q) {
    std::copy(q.begin(), q.end(), turns.begin() + static_cast<std::ptrdiff_t>(j) * 4);
}

// A point at rest in the space's frame, where the pose puts it.
V3 Placed(const ControlSpace& s, const V3& rest) {
    return Add(retarget::Turn(Q4{s.turn[0], s.turn[1], s.turn[2], s.turn[3]}, Sub(rest, V3{s.rest[0], s.rest[1], s.rest[2]})), V3{s.at[0], s.at[1], s.at[2]});
}
// The other way: a posed point back to the frame's rest.
V3 Unplaced(const ControlSpace& s, const V3& posed) {
    const Q4 inv = retarget::Conj(Q4{s.turn[0], s.turn[1], s.turn[2], s.turn[3]});
    return Add(retarget::Turn(inv, Sub(posed, V3{s.at[0], s.at[1], s.at[2]})), V3{s.rest[0], s.rest[1], s.rest[2]});
}

bool ValueAtRest(const ControlValue& v) {
    return std::fabs(v.turn[0]) < kRestTurn && std::fabs(v.turn[1]) < kRestTurn && std::fabs(v.turn[2]) < kRestTurn && std::fabs(v.move[0]) < kRestMove &&
           std::fabs(v.move[1]) < kRestMove && std::fabs(v.move[2]) < kRestMove && v.roll == 0 && v.rock == 0 && v.toeTap == 0 && v.curl == 0 &&
           v.spread == 0 && v.ik < 0;
}

bool SameValues(const std::vector<ControlValue>& a, const std::vector<ControlValue>& b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i) {
        const ControlValue &x = a[i], &y = b[i];
        if (x.control != y.control || x.roll != y.roll || x.rock != y.rock || x.toeTap != y.toeTap || x.curl != y.curl || x.spread != y.spread || x.ik != y.ik)
            return false;
        for (int k = 0; k < 4; ++k) if (x.turn[k] != y.turn[k]) return false;
        for (int k = 0; k < 3; ++k) if (x.move[k] != y.move[k]) return false;
    }
    return true;
}

ControlValue* ValueEntry(std::vector<ControlValue>& values, const std::string& control) {
    auto it = std::lower_bound(values.begin(), values.end(), control, [](const ControlValue& v, const std::string& n) { return v.control < n; });
    if (it == values.end() || it->control != control) {
        ControlValue made;
        made.control = control;
        it = values.insert(it, std::move(made));
    }
    return &*it;
}

bool Number(const json::Value* v, float& out) {
    if (!v->IsNumber() || !std::isfinite(v->AsNumber())) return false;
    out = static_cast<float>(v->AsNumber());
    return true;
}

// A unit turn from [x, y, z, w], w not negative. False when it has no length.
bool TurnFrom(const float t[4], float out[4]) {
    const double length = std::sqrt(static_cast<double>(t[0]) * t[0] + t[1] * t[1] + t[2] * t[2] + t[3] * t[3]);
    if (!(length > 1e-6)) return false;
    const double sign = t[3] < 0 ? -1.0 : 1.0;
    for (int k = 0; k < 4; ++k) out[k] = static_cast<float>(t[k] * sign / length);
    return true;
}

int32_t TopOf(const Rig& rig, int32_t j) {
    while (rig.joints[static_cast<size_t>(j)].parent >= 0) j = rig.joints[static_cast<size_t>(j)].parent;
    return j;
}

// The ground under a foot, as a height in rest space: the skeleton's top
// joint when it stands at or below the foot (a floor root), else the foot's
// own lowest joint (a skeleton whose top joint is the hips).
double GroundUnder(const Rig& rig, int32_t ankle) {
    double low = rig.joints[static_cast<size_t>(ankle)].at[1];
    for (size_t j = 0; j < rig.joints.size(); ++j) {
        int32_t p = static_cast<int32_t>(j);
        while (p >= 0 && p != ankle) p = rig.joints[static_cast<size_t>(p)].parent;
        if (p == ankle) low = std::min(low, static_cast<double>(rig.joints[j].at[1]));
    }
    const double top = rig.joints[static_cast<size_t>(TopOf(rig, ankle))].at[1];
    return top <= low ? top : low;
}

// A foot's roll pivots in its control's frame (the control on the ankle,
// level at rest): the ball under the toe joint, the heel behind the ankle
// and the tip ahead of the ball, on the ground under the foot.
void FootPivots(const Rig& rig, int32_t ankle, int32_t toe, FootRollIn& in) {
    const V3 a = At(rig.joints[static_cast<size_t>(ankle)]);
    const V3 t = At(rig.joints[static_cast<size_t>(toe)]);
    const double ground = GroundUnder(rig, ankle) - a[1];
    const V3 ahead{t[0] - a[0], 0, t[2] - a[2]};
    in.ballPivot[0] = ahead[0];
    in.ballPivot[1] = ground;
    in.ballPivot[2] = ahead[2];
    in.heel[0] = -0.35 * ahead[0];
    in.heel[1] = ground;
    in.heel[2] = -0.35 * ahead[2];
    in.tip[0] = 1.5 * ahead[0];
    in.tip[1] = ground;
    in.tip[2] = 1.5 * ahead[2];
}

JointPose* EntryOf(std::vector<JointPose>& pose, uint32_t joint) {
    auto it = std::lower_bound(pose.begin(), pose.end(), joint, [](const JointPose& p, uint32_t id) { return p.joint < id; });
    if (it == pose.end() || it->joint != joint) it = pose.insert(it, JointPose{joint, {0, 0, 0, 1}, {0, 0, 0}});
    return &*it;
}

// The kept poses ShowPose made, by the rig they are of; one dropped once
// its rig is gone.
struct Kept {
    std::weak_ptr<const Rig> rig;
    LivePose pose;
};

std::unordered_map<const Rig*, Kept>& KeptPoses() {
    static auto* kept = new std::unordered_map<const Rig*, Kept>();
    return *kept;
}

} // namespace

void SnapIkFk(const Rig& rig, const std::vector<Control>& list, const Control& c, bool toIk, std::vector<JointPose>& pose, std::vector<ControlValue>& values,
              SetNamed* named) {
    const std::string& name = c.name;
    int32_t chain[3];
    if (!controls::ChainOf(rig, c, chain)) return;
    if (InIk(c, values) != toIk) {
        // The limb unheld in the mode it is in: the hold is a layer over
        // both modes, so what is drawn stays. To IK, the target is where its
        // FK keys put it; to FK, the solve's own turns are keyed (a held toe
        // the solve leaves keys the toe's own turn), and let go, the limb is
        // the unheld IK's.
        std::vector<double> places, turns;
        if (toIk) {
            PoseLocal(rig, pose, places, turns);
            if (!rig.hold.empty()) {
                std::vector<char> unheld = SolvedJoints(rig, list, values);
                for (int32_t j : chain) unheld[static_cast<size_t>(j)] = 1;
                const int32_t toe = c.toe ? rig.IndexOfJoint(c.toe) : -1;
                if (toe >= 0) unheld[static_cast<size_t>(toe)] = 1;
                ApplyHold(rig, places, turns, &unheld);
            }
            SolveControls(rig, list, values, places, turns);
        } else {
            SolvedLocal(rig, list, pose, values, places, turns);
        }
        if (toIk) {
            std::vector<double> world;
            WorldFromLocal(rig, places, turns, world);
            const ControlSpace sp = SpaceOf(rig, c, places, turns);
            const V3 end{world[static_cast<size_t>(chain[2]) * 16 + 12], world[static_cast<size_t>(chain[2]) * 16 + 13], world[static_cast<size_t>(chain[2]) * 16 + 14]};
            const V3 mid{world[static_cast<size_t>(chain[1]) * 16 + 12], world[static_cast<size_t>(chain[1]) * 16 + 13], world[static_cast<size_t>(chain[1]) * 16 + 14]};
            const V3 root{world[static_cast<size_t>(chain[0]) * 16 + 12], world[static_cast<size_t>(chain[0]) * 16 + 13], world[static_cast<size_t>(chain[0]) * 16 + 14]};
            const Q4 endTurn = retarget::TurnOf(&world[static_cast<size_t>(chain[2]) * 16]);
            ControlValue* v = ValueEntry(values, name);
            if (named) named->controls.push_back(name);
            const V3 move = Sub(Unplaced(sp, end), At(rig.joints[static_cast<size_t>(chain[2])]));
            const Q4 turn = Unit(retarget::Mul(retarget::Conj(Q4{sp.turn[0], sp.turn[1], sp.turn[2], sp.turn[3]}), endTurn));
            for (int k = 0; k < 3; ++k) v->move[k] = static_cast<float>(move[static_cast<size_t>(k)]);
            const float raw[4] = {static_cast<float>(turn[0]), static_cast<float>(turn[1]), static_cast<float>(turn[2]), static_cast<float>(turn[3])};
            TurnFrom(raw, v->turn);
            v->roll = v->rock = v->toeTap = 0;
            v->ik = 1;
            // The pole in the bend plane the FK limb has now (a straight
            // limb keeps its pole).
            if (const Control* pc = controls::Find(list, c.pole)) {
                const V3 axis = Sub(end, root);
                const double axis2 = Dot(axis, axis);
                const double reach = Length(Sub(mid, root)) + Length(Sub(end, mid));
                if (axis2 > 0 && reach > 0) {
                    const V3 off = Sub(mid, Add(root, Scale(axis, Dot(Sub(mid, root), axis) / axis2)));
                    const double bend = Length(off);
                    if (bend > 1e-4 * reach) {
                        const V3 at = Add(mid, Scale(off, 0.5 * reach / bend));
                        const auto rest = RestPole(rig, *pc);
                        const V3 pm = Sub(Unplaced(sp, at), V3{rest[0], rest[1], rest[2]});
                        ControlValue* pv = ValueEntry(values, pc->name);
                        if (named) named->controls.push_back(pc->name);
                        for (int k = 0; k < 3; ++k) pv->move[k] = static_cast<float>(pm[static_cast<size_t>(k)]);
                    }
                }
            }
        } else {
            // The chain's joints (and a rolled toe) take the turns the IK
            // gave them.
            std::vector<int32_t> joints{chain[0], chain[1], chain[2]};
            const int32_t toe = c.toe ? rig.IndexOfJoint(c.toe) : -1;
            if (toe >= 0) joints.push_back(toe);
            for (int32_t j : joints) {
                JointPose* p = EntryOf(pose, rig.joints[static_cast<size_t>(j)].id);
                if (named) named->joints.push_back(p->joint);
                const Q4 q = TurnAt(turns, j);
                const float raw[4] = {static_cast<float>(q[0]), static_cast<float>(q[1]), static_cast<float>(q[2]), static_cast<float>(q[3])};
                TurnFrom(raw, p->turn);
            }
            ValueEntry(values, name)->ik = 0;
            if (named) named->controls.push_back(name);
        }
    }
}

bool ApplySet(const Rig& rig, const std::vector<Control>& list, const json::Value& set, const char* opName, std::vector<JointPose>& pose,
              std::vector<ControlValue>& values, SetNamed& named, std::string& error) {
    for (const json::Value& e : set.AsArray()) {
        if (e.IsObject() && e.Find("control")) {
            const std::string name = e.StringOr("control", "");
            const Control* c = controls::Find(list, name);
            if (!c) {
                error = std::string(opName) + ": no control " + name + " on this skeleton";
                return false;
            }
            if (c->kind == Kind::Fk) {
                error = std::string(opName) + ": " + name + " is an FK control; pose its joint";
                return false;
            }
            ControlValue* v = ValueEntry(values, name);
            float t[4], m[3];
            const json::Value* turn = e.Find("turn");
            const json::Value* move = e.Find("move");
            if ((turn && (!Numbers(turn, 4, t) || !TurnFrom(t, v->turn))) || (move && !Numbers(move, 3, m))) {
                error = std::string(opName) + ": a turn is [x, y, z, w], a move [x, y, z]";
                return false;
            }
            if (move) std::copy_n(m, 3, v->move);
            struct Field { const char* key; float* to; };
            const Field fields[] = {{"roll", &v->roll}, {"rock", &v->rock}, {"toeTap", &v->toeTap}, {"curl", &v->curl}, {"spread", &v->spread}};
            for (const Field& f : fields) {
                const json::Value* x = e.Find(f.key);
                if (x && !Number(x, *f.to)) {
                    error = std::string(opName) + ": " + f.key + " is a number";
                    return false;
                }
            }
            if (const json::Value* ik = e.Find("ik")) {
                if (!ik->IsBool()) {
                    error = std::string(opName) + ": ik is true or false";
                    return false;
                }
                v->ik = ik->AsBool() ? 1 : 0;
            }
            if (std::find(named.names.begin(), named.names.end(), name) == named.names.end()) named.names.push_back(name);
            if (std::find(named.controls.begin(), named.controls.end(), name) == named.controls.end()) named.controls.push_back(name);
            continue;
        }
        const json::Value* joint = e.IsObject() ? e.Find("joint") : nullptr;
        const int32_t at = joint ? JointOf(rig, *joint) : -1;
        if (at < 0) {
            error = std::string(opName) + ": no joint " + (joint ? Named(*joint) : std::string("named")) + " in this skeleton";
            return false;
        }
        JointPose* p = EntryOf(pose, rig.joints[static_cast<size_t>(at)].id);
        const json::Value* turn = e.Find("turn");
        const json::Value* move = e.Find("move");
        float t[4], m[3];
        if ((turn && !Numbers(turn, 4, t)) || (move && !Numbers(move, 3, m))) {
            error = std::string(opName) + ": a turn is [x, y, z, w], a move [x, y, z]";
            return false;
        }
        if (turn) {
            const double length = std::sqrt(static_cast<double>(t[0]) * t[0] + t[1] * t[1] + t[2] * t[2] + t[3] * t[3]);
            if (!(length > 1e-6)) {
                error = std::string(opName) + ": a turn is [x, y, z, w], a move [x, y, z]";
                return false;
            }
            // Held in the joint's motion, then one of the two signs: w not negative.
            Q4 turn{t[0] / length, t[1] / length, t[2] / length, t[3] / length};
            JointLimits limits;
            if (LimitsOf(rig.joints[static_cast<size_t>(at)], limits)) turn = Held(rig.joints[static_cast<size_t>(at)], limits, turn);
            const double sign = turn[3] < 0 ? -1.0 : 1.0;
            for (int k = 0; k < 4; ++k) p->turn[k] = static_cast<float>(turn[k] * sign);
        }
        if (move) std::copy_n(m, 3, p->move);
        const std::string& jointName = rig.joints[static_cast<size_t>(at)].name;
        if (std::find(named.names.begin(), named.names.end(), jointName) == named.names.end()) named.names.push_back(jointName);
        if (std::find(named.joints.begin(), named.joints.end(), p->joint) == named.joints.end()) named.joints.push_back(p->joint);
    }
    return true;
}

bool IsPoseOp(const std::string& name) {
    return name == "pose" || name == "hold";
}

namespace {

bool RunHoldOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* rig = mesh.GetRig();
    if (!rig || rig->joints.empty()) {
        error = "hold: this mesh has no skeleton";
        return false;
    }
    if (!mesh.WornFrom().empty()) {
        error = "hold: this body wears a Skeleton node; hold on the Skeleton node";
        return false;
    }
    const json::Value* set = op.Find("set");
    const json::Value* clear = op.Find("clear");
    if ((set ? 1 : 0) + (clear ? 1 : 0) != 1 || (set && !set->IsArray()) || (clear && !clear->IsArray() && !(clear->IsBool() && clear->AsBool()))) {
        error = "hold: give set: [{ joint, turn: [x, y, z, w] }, ..] or clear: [joints] or true";
        return false;
    }
    std::vector<HeldJoint> hold = rig->hold;
    std::vector<std::string> named;
    const auto name = [&](int32_t at) {
        const std::string& n = rig->joints[static_cast<size_t>(at)].name;
        if (std::find(named.begin(), named.end(), n) == named.end()) named.push_back(n);
    };
    if (set) {
        for (const json::Value& e : set->AsArray()) {
            const json::Value* joint = e.IsObject() ? e.Find("joint") : nullptr;
            const int32_t at = joint ? JointOf(*rig, *joint) : -1;
            if (at < 0) {
                error = "hold: no joint " + (joint ? Named(*joint) : std::string("named")) + " in this skeleton";
                return false;
            }
            float t[4];
            const json::Value* turn = e.Find("turn");
            const double length = turn && Numbers(turn, 4, t) ? std::sqrt(static_cast<double>(t[0]) * t[0] + t[1] * t[1] + t[2] * t[2] + t[3] * t[3]) : 0;
            if (!(length > 1e-6) || !std::isfinite(length)) {
                error = "hold: a turn is [x, y, z, w], not all zero";
                return false;
            }
            float p[3] = {0, 0, 0};
            const json::Value* place = e.Find("place");
            // Within kHoldPlaceMax, read as a double before it narrows.
            bool placeOk = place && Numbers(place, 3, p);
            for (size_t k = 0; placeOk && k < 3; ++k) placeOk = std::fabs(place->AsArray()[k].AsNumber()) <= kHoldPlaceMax;
            if (place && !placeOk) {
                error = "hold: a place is [x, y, z], each within 1e6";
                return false;
            }
            const uint32_t id = rig->joints[static_cast<size_t>(at)].id;
            auto it = std::lower_bound(hold.begin(), hold.end(), id, [](const HeldJoint& h, uint32_t j) { return h.joint < j; });
            if (it == hold.end() || it->joint != id) it = hold.insert(it, HeldJoint{id, {}});
            // The w-positive one of q and -q, so a saved hold reads back the same.
            const double sign = t[3] < 0 ? -1.0 : 1.0;
            for (size_t k = 0; k < 4; ++k) it->turn[k] = static_cast<float>(t[k] * sign / length);
            it->placed = place != nullptr;
            std::copy_n(p, 3, it->place);
            name(at);
        }
    } else if (clear->IsBool()) {
        hold.clear();
    } else {
        for (const json::Value& e : clear->AsArray()) {
            const int32_t at = JointOf(*rig, e);
            if (at < 0) {
                error = "hold: no joint " + Named(e) + " in this skeleton";
                return false;
            }
            const uint32_t id = rig->joints[static_cast<size_t>(at)].id;
            hold.erase(std::remove_if(hold.begin(), hold.end(), [&](const HeldJoint& h) { return h.joint == id; }), hold.end());
            name(at);
        }
    }
    const std::string label = set ? (named.size() == 1 ? "Hold " + controls::PlainName(named[0]) : "Hold " + std::to_string(named.size()) + " joints")
                                  : clear->IsBool() || named.size() != 1 ? std::string("Let Go") : "Let go of " + controls::PlainName(named[0]);
    const bool same = hold.size() == rig->hold.size() &&
                      std::equal(hold.begin(), hold.end(), rig->hold.begin(), [](const HeldJoint& a, const HeldJoint& b) { return a.joint == b.joint && std::equal(a.turn, a.turn + 4, b.turn) && a.placed == b.placed && std::equal(a.place, a.place + 3, b.place); });
    out.label = label;
    if (same) {
        // Nothing moved: no step.
        out.edit = false;
        return true;
    }
    auto made = std::make_shared<Rig>(*rig);
    made->hold = std::move(hold);
    // The keyed clips' played bakes follow the hold.
    RebakeKeyed(*made);
    auto m = std::make_shared<MeshData>(mesh);
    m->SetRig(std::shared_ptr<const Rig>(std::move(made)));
    out.edit = true;
    out.geometry = true;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace

bool RunPoseOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    if (op.StringOr("op", "") == "hold") return RunHoldOp(op, mesh, out, error);
    const Rig* rig = mesh.GetRig();
    if (!rig || rig->joints.empty()) {
        error = "pose: this mesh has no skeleton";
        return false;
    }
    if (!mesh.WornFrom().empty()) {
        error = "pose: this body wears a Skeleton node; pose the Skeleton node";
        return false;
    }
    const json::Value* set = op.Find("set");
    const json::Value* reset = op.Find("reset");
    const json::Value* ikfk = op.Find("ikfk");
    const json::Value* spec = op.Find("controls");
    const int given = (set ? 1 : 0) + (reset ? 1 : 0) + (ikfk ? 1 : 0);
    if ((set && !set->IsArray()) || (reset && !reset->IsArray() && !(reset->IsBool() && reset->AsBool())) || (ikfk && !ikfk->IsObject()) || given != 1 ||
        (spec && !spec->IsArray())) {
        error = "pose: give set: [{ joint | control, .. }, ..], reset: [names] or true, or ikfk: { control, to }";
        return false;
    }
    // The controls the op names and solves with; stored with the rig here
    // when it has none and a spec came, so every view solves the same.
    std::vector<Control> kept;
    const bool stored = controls::Stored(*rig, kept);
    const std::vector<Control> list = controls::Resolve(*rig, spec);
    const bool storeList = spec && !spec->AsArray().empty() && (stored ? list.size() > kept.size() : rig->controls.empty());
    std::vector<JointPose> pose = rig->pose;
    std::vector<ControlValue> values = rig->controlPose;
    std::string label;
    if (ikfk) {
        const std::string name = ikfk->StringOr("control", "");
        const std::string to = ikfk->StringOr("to", "");
        const Control* c = controls::Find(list, name);
        int32_t chain[3];
        if (!c || c->kind != Kind::Ik || !controls::ChainOf(*rig, *c, chain) || (to != "ik" && to != "fk")) {
            error = c && c->kind == Kind::Ik && (to == "ik" || to == "fk") ? "pose: " + name + "'s chain is broken" : "pose: ikfk is { control: an ik control, to: \"ik\" or \"fk\" }";
            return false;
        }
        const bool toIk = to == "ik";
        label = std::string("Switch ") + controls::PlainName(name) + " to " + (toIk ? "IK" : "FK");
        SnapIkFk(*rig, list, *c, toIk, pose, values, nullptr);
    } else if (set) {
        SetNamed named;
        if (!ApplySet(*rig, list, *set, "pose", pose, values, named, error)) return false;
        label = named.names.size() == 1 ? "Pose " + controls::PlainName(named.names[0]) : "Pose " + std::to_string(named.names.size()) + " controls";
    } else if (reset->IsBool()) {
        pose.clear();
        values.clear();
        label = "Back to Rest Pose";
    } else {
        std::vector<std::string> named;
        for (const json::Value& e : reset->AsArray()) {
            const int32_t at = JointOf(*rig, e);
            std::string name;
            if (at >= 0) {
                const uint32_t id = rig->joints[static_cast<size_t>(at)].id;
                pose.erase(std::remove_if(pose.begin(), pose.end(), [&](const JointPose& p) { return p.joint == id; }), pose.end());
                name = rig->joints[static_cast<size_t>(at)].name;
            } else if (e.IsString() && controls::Find(list, e.AsString())) {
                name = e.AsString();
                // Back to rest, its IK or FK kept: a reset never switches a limb.
                const ControlValue* v = ValueOf(values, name);
                const int8_t ik = v ? v->ik : -1;
                values.erase(std::remove_if(values.begin(), values.end(), [&](const ControlValue& x) { return x.control == name; }), values.end());
                if (ik >= 0) ValueEntry(values, name)->ik = ik;
            } else {
                error = "pose: no joint or control " + Named(e) + " on this skeleton";
                return false;
            }
            if (std::find(named.begin(), named.end(), name) == named.end()) named.push_back(name);
        }
        label = named.size() == 1 ? "Reset " + controls::PlainName(named[0]) : "Reset " + std::to_string(named.size()) + " controls";
    }
    pose.erase(std::remove_if(pose.begin(), pose.end(), AtRest), pose.end());
    // A limb in its own default mode keeps no mode.
    for (ControlValue& v : values) {
        const Control* c = controls::Find(list, v.control);
        if (c && v.ik >= 0 && (v.ik == 1) == c->ik) v.ik = -1;
    }
    values.erase(std::remove_if(values.begin(), values.end(), ValueAtRest), values.end());
    if (Same(pose, rig->pose) && SameValues(values, rig->controlPose) && !storeList) {
        // Nothing moved: no step.
        out.edit = false;
        out.label = label;
        return true;
    }
    auto made = std::make_shared<Rig>(*rig);
    made->pose = std::move(pose);
    made->controlPose = std::move(values);
    if (storeList) made->controls = controls::StoredText(list);
    auto m = std::make_shared<MeshData>(mesh);
    m->SetRig(std::shared_ptr<const Rig>(std::move(made)));
    out.edit = true;
    out.geometry = true;
    out.label = std::move(label);
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

void PoseLocal(const Rig& rig, const std::vector<JointPose>& pose, std::vector<double>& places, std::vector<double>& turns) {
    SampleLocal(rig, nullptr, 0, places, turns);
    for (const JointPose& p : pose) {
        const int32_t j = rig.IndexOfJoint(p.joint);
        if (j < 0) continue;
        // Held in the joint's motion (a hinge, a ball's range): a key made
        // before the limit was set, or blended between two, stays inside.
        Q4 turn{p.turn[0], p.turn[1], p.turn[2], p.turn[3]};
        JointLimits limits;
        if (LimitsOf(rig.joints[static_cast<size_t>(j)], limits)) turn = Held(rig.joints[static_cast<size_t>(j)], limits, turn);
        for (size_t k = 0; k < 4; ++k) turns[static_cast<size_t>(j) * 4 + k] = turn[k];
        for (size_t k = 0; k < 3; ++k) places[static_cast<size_t>(j) * 3 + k] += p.move[k];
    }
}

void HeldLocal(const Rig& rig, const std::vector<JointPose>& pose, std::vector<double>& places, std::vector<double>& turns) {
    PoseLocal(rig, pose, places, turns);
    ApplyHold(rig, places, turns);
}

const ControlValue* ValueOf(const std::vector<ControlValue>& values, const std::string& control) {
    auto it = std::lower_bound(values.begin(), values.end(), control, [](const ControlValue& v, const std::string& n) { return v.control < n; });
    return it != values.end() && it->control == control ? &*it : nullptr;
}

bool InIk(const Control& ik, const std::vector<ControlValue>& values) {
    const ControlValue* v = ValueOf(values, ik.name);
    return v && v->ik >= 0 ? v->ik == 1 : ik.ik;
}

ControlSpace SpaceOf(const Rig& rig, const Control& c, const std::vector<double>& places, const std::vector<double>& turns) {
    ControlSpace s;
    const int32_t j = c.drives.empty() ? -1 : rig.IndexOfJoint(c.drives[0]);
    if (j < 0 || places.size() < rig.joints.size() * 3 || turns.size() < rig.joints.size() * 4) return s;
    const int32_t top = TopOf(rig, j);
    const Q4 q = TurnAt(turns, top);
    const V3 at = PlaceOf(places, top);
    std::copy(q.begin(), q.end(), s.turn.begin());
    std::copy(at.begin(), at.end(), s.at.begin());
    std::copy_n(rig.joints[static_cast<size_t>(top)].at, 3, s.rest.begin());
    return s;
}

std::array<double, 3> RestPole(const Rig& rig, const Control& c) {
    int32_t chain[3];
    if (!controls::ChainOf(rig, c, chain)) return {0, 0, 0};
    const V3 a = At(rig.joints[static_cast<size_t>(chain[0])]);
    const V3 b = At(rig.joints[static_cast<size_t>(chain[1])]);
    const V3 e = At(rig.joints[static_cast<size_t>(chain[2])]);
    const double reach = Length(Sub(b, a)) + Length(Sub(e, b));
    const V3 axis = Sub(e, a);
    const double axis2 = Dot(axis, axis);
    // The pole's side by poleDir, square to the chain.
    V3 dir{c.poleDir[0], c.poleDir[1], c.poleDir[2]};
    if (axis2 > 0) dir = Sub(dir, Scale(axis, Dot(dir, axis) / axis2));
    if (!(Length(dir) > 1e-9)) dir = {0, 0, 1};
    dir = Scale(dir, 1 / Length(dir));
    // The rest bend's own side when it has one and it agrees: then the
    // pole is in the rest bend plane and IK at rest is the rest.
    if (axis2 > 0) {
        const V3 off = Sub(b, Add(a, Scale(axis, Dot(Sub(b, a), axis) / axis2)));
        const double bend = Length(off);
        if (bend > 1e-6 * reach && Dot(off, dir) > 0.7 * bend) dir = Scale(off, 1 / bend);
    }
    const V3 at = Add(b, Scale(dir, 0.5 * reach));
    return {at[0], at[1], at[2]};
}

bool ControlWorld(const Rig& rig, const std::vector<Control>& list, const Control& c, const std::vector<ControlValue>& values, const std::vector<double>& places,
                  const std::vector<double>& turns, double out[16]) {
    int32_t chain[3];
    if ((c.kind != Kind::Ik && c.kind != Kind::Pole) || !controls::ChainOf(rig, c, chain)) return false;
    const ControlSpace sp = SpaceOf(rig, c, places, turns);
    const ControlValue* v = ValueOf(values, c.name);
    V3 at;
    Q4 turn{0, 0, 0, 1};
    if (c.kind == Kind::Ik) {
        V3 rest = At(rig.joints[static_cast<size_t>(chain[2])]);
        if (v) rest = Add(rest, V3{v->move[0], v->move[1], v->move[2]});
        at = Placed(sp, rest);
        turn = retarget::Mul(Q4{sp.turn[0], sp.turn[1], sp.turn[2], sp.turn[3]}, v ? Q4{v->turn[0], v->turn[1], v->turn[2], v->turn[3]} : Q4{0, 0, 0, 1});
    } else {
        const auto rest = RestPole(rig, c);
        V3 p{rest[0], rest[1], rest[2]};
        if (v) p = Add(p, V3{v->move[0], v->move[1], v->move[2]});
        at = Placed(sp, p);
        turn = Q4{sp.turn[0], sp.turn[1], sp.turn[2], sp.turn[3]};
    }
    (void)list;
    turn = Unit(turn);
    const double x = turn[0], y = turn[1], z = turn[2], w = turn[3];
    const double m[16] = {1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
                          2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
                          2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
                          at[0], at[1], at[2], 1};
    std::copy(m, m + 16, out);
    return true;
}

void SolveControls(const Rig& rig, const std::vector<Control>& list, const std::vector<ControlValue>& values, std::vector<double>& places, std::vector<double>& turns,
                   const std::string& flip) {
    if (list.empty() || places.size() < rig.joints.size() * 3 || turns.size() < rig.joints.size() * 4) return;
    // Each hand's curl and spread: on top of its fingers' own turns, about
    // their orient's channels.
    for (const Control& c : list) {
        if (c.kind != Kind::Curl) continue;
        const ControlValue* v = ValueOf(values, c.name);
        if (!v || (v->curl == 0 && v->spread == 0)) continue;
        for (size_t k = 1; k < c.drives.size() && k < c.curl.size() && k < c.spread.size(); ++k) {
            const int32_t j = rig.IndexOfJoint(c.drives[k]);
            if (j < 0) continue;
            const V3 deg{v->curl * c.curl[k][0] + v->spread * c.spread[k][0], v->curl * c.curl[k][1] + v->spread * c.spread[k][1],
                         v->curl * c.curl[k][2] + v->spread * c.spread[k][2]};
            if (deg[0] == 0 && deg[1] == 0 && deg[2] == 0) continue;
            const Joint& jt = rig.joints[static_cast<size_t>(j)];
            const Q4 o{jt.orient[0], jt.orient[1], jt.orient[2], jt.orient[3]};
            const Q4 key = retarget::Mul(retarget::Mul(o, retarget::FromEulerDegrees(deg, static_cast<uint8_t>(jt.rotateOrder))), retarget::Conj(o));
            PutTurn(turns, j, Unit(retarget::Mul(TurnAt(turns, j), key)));
        }
    }
    // The limbs in IK, each aimed at its control with the bend toward its
    // pole; a foot rolled on its control first.
    std::vector<IKLimb> limbs;
    // Each limb's root and middle held in their joints' motion: two a limb,
    // sized first so the limbs' pointers stay put.
    std::vector<JointLimits> limits(list.size() * 2);
    for (const Control& c : list) {
        int32_t chain[3];
        if (c.kind != Kind::Ik) continue;
        const bool on = InIk(c, values) != (!flip.empty() && c.name == flip);
        if (!on || !controls::ChainOf(rig, c, chain)) continue;
        double control[16];
        ControlWorld(rig, list, c, values, places, turns, control);
        IKLimb limb;
        limb.root = chain[0];
        limb.mid = chain[1];
        limb.end = chain[2];
        limb.orientEnd = true;
        JointLimits* held = &limits[limbs.size() * 2];
        if (LimitsOf(rig.joints[static_cast<size_t>(chain[0])], held[0])) limb.rootLimits = &held[0];
        if (LimitsOf(rig.joints[static_cast<size_t>(chain[1])], held[1])) limb.midLimits = &held[1];
        const Q4 endTurn = Unit(retarget::TurnOf(control));
        std::copy(endTurn.begin(), endTurn.end(), limb.endTurn);
        std::copy(control + 12, control + 15, limb.target);
        const Control* pc = controls::Find(list, c.pole);
        double pole[16];
        if (pc && ControlWorld(rig, list, *pc, values, places, turns, pole)) {
            std::copy(pole + 12, pole + 15, limb.pole);
        } else {
            const ControlSpace sp = SpaceOf(rig, c, places, turns);
            const auto rest = RestPole(rig, c);
            const V3 at = Placed(sp, V3{rest[0], rest[1], rest[2]});
            std::copy(at.begin(), at.end(), limb.pole);
        }
        const int32_t toe = c.toe ? rig.IndexOfJoint(c.toe) : -1;
        const ControlValue* v = ValueOf(values, c.name);
        if (toe >= 0 && rig.joints[static_cast<size_t>(toe)].parent == chain[2] && v && (v->roll != 0 || v->rock != 0 || v->toeTap != 0)) {
            FootRollIn in;
            in.ankle = chain[2];
            in.ball = toe;
            std::copy(control, control + 16, in.control);
            FootPivots(rig, chain[2], toe, in);
            in.roll = v->roll;
            in.rock = v->rock;
            in.toeTap = v->toeTap;
            const FootRollOut rolled = FootRoll(rig, in);
            std::copy(rolled.ankle + 12, rolled.ankle + 15, limb.target);
            const Q4 ankleTurn = Unit(retarget::TurnOf(rolled.ankle));
            std::copy(ankleTurn.begin(), ankleTurn.end(), limb.endTurn);
            const Q4 ball{rolled.ballTurn[0], rolled.ballTurn[1], rolled.ballTurn[2], rolled.ballTurn[3]};
            PutTurn(turns, toe, Unit(retarget::Mul(ball, TurnAt(turns, toe))));
        }
        limbs.push_back(limb);
    }
    if (!limbs.empty()) SolveLimbs(rig, limbs.data(), limbs.size(), places, turns);
}

std::vector<char> SolvedJoints(const Rig& rig, const std::vector<Control>& list, const std::vector<ControlValue>& values, const std::string& flip) {
    std::vector<char> out(rig.joints.size(), 0);
    for (const Control& c : list) {
        int32_t chain[3];
        if (c.kind != Kind::Ik) continue;
        const bool on = InIk(c, values) != (!flip.empty() && c.name == flip);
        if (!on || !controls::ChainOf(rig, c, chain)) continue;
        for (int32_t j : chain) out[static_cast<size_t>(j)] = 1;
        const int32_t toe = c.toe ? rig.IndexOfJoint(c.toe) : -1;
        if (toe >= 0) out[static_cast<size_t>(toe)] = 1;
    }
    return out;
}

void SolvedLocal(const Rig& rig, const std::vector<Control>& list, const std::vector<JointPose>& pose, const std::vector<ControlValue>& values,
                 std::vector<double>& places, std::vector<double>& turns, const std::string& flip) {
    PoseLocal(rig, pose, places, turns);
    if (!rig.hold.empty()) {
        const std::vector<char> solved = SolvedJoints(rig, list, values, flip);
        ApplyHold(rig, places, turns, &solved);
    }
    SolveControls(rig, list, values, places, turns, flip);
}

void PosedLocal(const Rig& rig, const std::vector<Control>& list, const std::vector<JointPose>& pose, const std::vector<ControlValue>& values,
                std::vector<double>& places, std::vector<double>& turns, const std::string& flip) {
    SolvedLocal(rig, list, pose, values, places, turns, flip);
    // Curl, spread and IK moved what they drive; a held joint wins.
    ApplyHold(rig, places, turns);
}

void PoseWorld(const Rig& rig, const std::vector<Control>& list, const std::vector<JointPose>& pose, const std::vector<ControlValue>& values,
               std::vector<double>& world) {
    std::vector<double> places, turns;
    PosedLocal(rig, list, pose, values, places, turns);
    ApplyTwists(rig, turns);
    WorldFromLocal(rig, places, turns, world);
}

std::vector<Control> KeptControls(const Rig& rig) {
    std::vector<Control> list;
    if (!controls::Stored(rig, list)) list.clear();
    return list;
}

void KeptWorld(const Rig& rig, std::vector<double>& world) {
    PoseWorld(rig, KeptControls(rig), rig.pose, rig.controlPose, world);
}

const LivePose* ShowPose(const std::string& skeletonNodeId, const std::shared_ptr<const Rig>& rig) {
    if (!rig) return nullptr;
    const LivePose* live = FindLivePose(skeletonNodeId);
    if (live && live->rig == rig) return live;
    if (rig->pose.empty() && rig->controlPose.empty() && rig->hold.empty()) return nullptr;
    auto& kept = KeptPoses();
    auto it = kept.find(rig.get());
    // The same address may be a new rig once the old one went.
    if (it != kept.end() && it->second.rig.lock() != rig) {
        kept.erase(it);
        it = kept.end();
    }
    if (it == kept.end()) {
        if (kept.size() >= 64) {
            for (auto k = kept.begin(); k != kept.end();) k = k->second.rig.expired() ? kept.erase(k) : std::next(k);
        }
        Kept made;
        made.rig = rig;
        KeptWorld(*rig, made.pose.world);
        made.pose.version = NewPoseVersion();
        it = kept.emplace(rig.get(), std::move(made)).first;
    }
    return &it->second.pose;
}

} // namespace magerie::mesh::anim
