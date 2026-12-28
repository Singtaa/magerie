#include "mesh/retarget/ClipRetarget.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshPrimitives.h"
#include "mesh/MeshRig.h"
#include "mesh/anim/ClipEdit.h"
#include "mesh/anim/Solve.h"
#include "mesh/retarget/Conform.h"
#include "mesh/retarget/HandContact.h"
#include "mesh/retarget/ProposeMap.h"
#include "mesh/retarget/RetargetText.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <map>
#include <numeric>
#include <optional>

namespace magerie::mesh {
namespace {

using namespace retarget;
using json::Value;

constexpr Q4 kIdentity{0, 0, 0, 1};
constexpr double kEpsilon = 1e-8;
constexpr size_t kMaxKeys = 20000000;

V3 Plus(const V3& a, const V3& b) { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
V3 Minus(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
V3 Scale(const V3& a, double s) { return {a[0] * s, a[1] * s, a[2] * s}; }
V3 Mix(const V3& a, const V3& b, double t) { return Plus(a, Scale(Minus(b, a), t)); }
V3 Cross(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
double Dot(const V3& a, const V3& b) { return std::inner_product(a.begin(), a.end(), b.begin(), 0.0); }
double Length(const V3& v) { return std::sqrt(Dot(v, v)); }

Q4 Unit(const Q4& q) {
    const double s = std::sqrt(std::inner_product(q.begin(), q.end(), q.begin(), 0.0));
    return s > kEpsilon ? Q4{q[0] / s, q[1] / s, q[2] / s, q[3] / s} : kIdentity;
}

Q4 MixTurn(const Q4& a, const Q4& b, double t) {
    const double sign = std::inner_product(a.begin(), a.end(), b.begin(), 0.0) < 0 ? -1 : 1;
    Q4 q;
    for (size_t k = 0; k < q.size(); ++k) q[k] = a[k] * (1 - t) + b[k] * (sign * t);
    return Unit(q);
}

Q4 Align(const V3& from, const V3& to) {
    const double length = Length(from) * Length(to);
    if (length < kEpsilon) return kIdentity;
    const double w = length + Dot(from, to);
    V3 axis = Cross(from, to);
    if (w < length * kEpsilon) {
        axis = Cross(from, std::abs(from[0]) < std::abs(from[1]) ? V3{1, 0, 0} : V3{0, 1, 0});
        const double n = Length(axis);
        return n > kEpsilon ? Q4{axis[0] / n, axis[1] / n, axis[2] / n, 0} : kIdentity;
    }
    return Unit({axis[0] / length, axis[1] / length, axis[2] / length, w / length});
}

V3 At(const Rig& rig, int32_t joint) {
    const float* p = rig.joints[joint].at;
    return {p[0], p[1], p[2]};
}
V3 At(const std::vector<double>& world, int32_t joint) {
    const double* p = &world[joint * 16 + 12];
    return {p[0], p[1], p[2]};
}
V3 At(const Rig& rig, const MapEntry& entry) {
    return entry.b < 0 ? At(rig, entry.a) : Mix(At(rig, entry.a), At(rig, entry.b), entry.t);
}
V3 At(const std::vector<double>& world, const MapEntry& entry) {
    return entry.b < 0 ? At(world, entry.a) : Mix(At(world, entry.a), At(world, entry.b), entry.t);
}
Q4 Rotation(const std::vector<double>& world, const MapEntry& entry) {
    const Q4 a = TurnOf(&world[entry.a * 16]);
    return entry.b < 0 ? a : MixTurn(a, TurnOf(&world[entry.b * 16]), entry.t);
}

struct ChainSpec {
    const char* name;
    std::array<const char*, 4> roles;
    bool limb = false;
};
constexpr ChainSpec kChains[] = {
    {"body", {"pelvis", "spine", "chest", "upperChest"}},
    {"head", {"neck", "head", nullptr, nullptr}},
    {"arm.L", {"arm.L", "forearm.L", "hand.L", nullptr}, true},
    {"arm.R", {"arm.R", "forearm.R", "hand.R", nullptr}, true},
    {"leg.L", {"thigh.L", "shin.L", "foot.L", "toe.L"}, true},
    {"leg.R", {"thigh.R", "shin.R", "foot.R", "toe.R"}, true},
};
constexpr size_t kLeftArm = 2, kRightArm = 3, kFirstLeg = 4;

struct Role {
    MapEntry source;
    int32_t target = -1;
    Q4 align = kIdentity;
    double fk = 1;
    bool Mapped() const { return source.a >= 0 && target >= 0; }
};

struct Chain {
    std::array<size_t, 4> roles{};
    double fk = 1, reach = 1, matchSource = 1, orientation = 1;
    double swivel = 0;
    V3 offset{};
    double sourceLength = 0, targetLength = 0;
    bool ik = false;
    bool toe = false;
    double totalError = 0, maxError = 0;
    uint32_t worstFrame = 0;
    std::vector<double> errors, sourceErrors;
    std::vector<V3> sourceContacts, targetContacts;
    int32_t grip = -1;
    V3 gripOffset{};
};

struct ToolGrip {
    V3 offset{};
    std::optional<Q4> rotation;
};

bool Below(const Rig& rig, int32_t joint, int32_t ancestor) {
    for (int32_t p = rig.joints[joint].parent; p >= 0; p = rig.joints[p].parent) if (p == ancestor) return true;
    return false;
}

bool Maps(const MeshData& mesh, const Value& templ, const Value* map, std::vector<std::string>& names,
          std::vector<TemplateJoint>& joints, std::vector<MapEntry>& entries, std::vector<std::string>& missing, std::string& error) {
    Value proposal;
    if (!map) {
        const std::string proposed = ProposeMapJson(mesh, templ, error);
        if (proposed.empty() || !json::Parse(proposed, proposal)) return false;
        map = &proposal;
    }
    return ReadConformMap(templ, *map, *mesh.GetRig(), names, joints, entries, missing, error);
}

bool ReadWeight(const Value& settings, const char* name, double& out) {
    const Value* v = settings.Find(name);
    if (!v) return true;
    if (!v->IsNumber() || v->AsNumber() < 0 || v->AsNumber() > 1) return false;
    out = v->AsNumber();
    return true;
}

struct ClipTransfer {
    const Rig& source;
    const Rig& target;
    ClipTransfer(const Rig& source, const Rig& target) : source(source), target(target) {}
    std::vector<std::string> names;
    std::vector<Role> roles;
    std::vector<int32_t> roleOfJoint;
    std::array<Chain, std::size(kChains)> chains;
    Q4 basis = kIdentity;
    V3 sourceOrigin{}, targetOrigin{};
    size_t pelvis = 0, root = 0;
    double hipsScale = 1;
    bool inPlace = false;
    bool groundFromLeg = false;
    bool holdGrip = false;
    std::optional<ToolGrip> toolGrip;
    bool handPose = false;
    double handScale = 1;
    double palmLength = 0;
    size_t chest = 0;
    double torsoScale = 1;
    HandContact sourceHands, targetHands;
    std::vector<double> handSpanErrors;
    std::vector<double> gripFrameErrors;
    std::vector<Value> handDirectionErrors;
    std::vector<Value> handMidpointErrors;
    std::vector<Value> sourceHandGaps, targetHandGaps, handContactErrors;

    size_t Index(const char* name) const {
        return name ? static_cast<size_t>(std::find(names.begin(), names.end(), name) - names.begin()) : names.size();
    }
    V3 SourcePoint(const V3& p) const { return Plus(targetOrigin, Turn(basis, Minus(p, sourceOrigin))); }
    Q4 SourceTurn(const Q4& q) const { return Mul(Mul(basis, q), Conj(basis)); }

    bool Setup(const MeshData& from, const MeshData& to, const Value& request, std::vector<std::string>& missing, std::string& error);
    std::optional<Q4> AlignPalm(size_t hand, const Q4& neutralBasis) const;
    double HandScale();
    double HandGapGoal(double sourceGap) const;
    V3 HandMidpointGoal(const std::vector<double>& world, const V3& targetHips, const Q4& targetHipTurn,
                        const V3& targetChest) const;
    void Solve(const std::vector<double>& world, uint32_t frame, std::vector<double>& places, std::vector<double>& turns);
    void Measure(const std::vector<double>& sourceWorld, const std::vector<double>& targetWorld,
                 const std::array<V3, std::size(kChains)>& goals,
                 const std::array<V3, std::size(kChains)>& sourceGoals, uint32_t frame,
                 std::optional<double> handSourceGap = std::nullopt);
    V3 Contact(const std::vector<double>& world, const Chain& chain) const;
    Value Report(const Clip& clip, const std::vector<std::string>& missing, bool inspect) const;
};

std::optional<Q4> ClipTransfer::AlignPalm(size_t hand, const Q4& neutralBasis) const {
    const bool left = names[hand] == "hand.L";
    const size_t middle = Index(left ? "middle1.L" : "middle1.R");
    if (middle >= roles.size() || !roles[middle].Mapped()) return std::nullopt;
    const auto sourceSpan = [&](size_t a, size_t b) { return Turn(neutralBasis, Minus(At(source, roles[b].source), At(source, roles[a].source))); };
    const auto targetSpan = [&](size_t a, size_t b) { return Minus(At(target, roles[b].target), At(target, roles[a].target)); };
    V3 aim = sourceSpan(hand, middle);
    const double length = Length(aim);
    if (length < kEpsilon) return std::nullopt;
    aim = Scale(aim, 1 / length);
    const Q4 swing = Align(targetSpan(hand, middle), aim);
    const size_t index = Index(left ? "index1.L" : "index1.R"), little = Index(left ? "pinky1.L" : "pinky1.R");
    if (index >= roles.size() || little >= roles.size() || !roles[index].Mapped() || !roles[little].Mapped()) return swing;
    const auto palm = [&](const V3& span) { return Minus(span, Scale(aim, Dot(span, aim))); };
    const V3 from = palm(Turn(swing, targetSpan(little, index)));
    const V3 to = palm(sourceSpan(little, index));
    return Mul(Align(from, to), swing);
}

double ClipTransfer::HandScale() {
    double sourcePalms = 0, targetPalms = 0;
    int palms = 0;
    for (size_t side = kLeftArm; side <= kRightArm; ++side) {
        const Role& hand = roles[chains[side].roles[2]];
        const size_t middle = Index(side == kLeftArm ? "middle1.L" : "middle1.R");
        if (middle >= roles.size() || !roles[middle].Mapped()) continue;
        const Role& knuckle = roles[middle];
        if (!Below(source, knuckle.source.a, hand.source.a) || !Below(target, knuckle.target, hand.target)) continue;
        const double from = Length(Minus(At(source, knuckle.source), At(source, hand.source)));
        const double to = Length(Minus(At(target, knuckle.target), At(target, hand.target)));
        if (from <= kEpsilon || to <= kEpsilon) continue;
        sourcePalms += from;
        targetPalms += to;
        ++palms;
    }
    const Chain& left = chains[kLeftArm];
    const Chain& right = chains[kRightArm];
    palmLength = palms > 0 ? targetPalms / palms : 0.06 * (left.targetLength + right.targetLength);
    return palms > 0 ? targetPalms / sourcePalms : (left.targetLength + right.targetLength) / (left.sourceLength + right.sourceLength);
}

double ClipTransfer::HandGapGoal(double sourceGap) const {
    const double scaled = sourceGap * handScale;
    const double band = 0.25 * palmLength;
    const double t = std::clamp((scaled - band) / band, 0.0, 1.0);
    // A clasp can be slightly open or intersect in the authored mesh. Bring
    // both to contact, then smoothly return to the authored clearance.
    return std::max(0.0005, scaled * t * t * (3 - 2 * t));
}

bool ClipTransfer::Setup(const MeshData& from, const MeshData& to, const Value& request, std::vector<std::string>& missing, std::string& error) {
    const Value* templ = request.FindObject("template");
    if (!templ) {
        error = "Choose a skeleton template for the chain roles.";
        return false;
    }
    std::vector<TemplateJoint> skeleton;
    std::vector<MapEntry> sourceMap, targetMap;
    if (!Maps(from, *templ, request.Find("sourceMap"), names, skeleton, sourceMap, missing, error) ||
        !Maps(to, *templ, request.Find("targetMap"), names, skeleton, targetMap, missing, error)) return false;

    roles.resize(names.size());
    roleOfJoint.assign(target.joints.size(), -1);
    for (size_t j = 0; j < roles.size(); ++j) {
        roles[j].source = sourceMap[j];
        const int32_t t = targetMap[j].a;
        if (t < 0 || targetMap[j].b >= 0 || target.joints[t].twistFrom || roleOfJoint[t] >= 0 || sourceMap[j].a < 0) continue;
        roles[j].target = t;
        roleOfJoint[t] = static_cast<int32_t>(j);
    }
    pelvis = Index("pelvis");
    root = Index("root");
    if (pelvis == roles.size() || !roles[pelvis].Mapped()) {
        error = "Map the pelvis on both skeletons.";
        return false;
    }

    const Value* settings = request.Find("chains");
    if (settings && !settings->IsObject()) {
        error = "Chain settings must be an object indexed by chain name.";
        return false;
    }
    if (settings) for (const auto& entry : settings->AsObject()) {
        const std::string& name = entry.first;
        if (!entry.second.IsObject() || std::none_of(std::begin(kChains), std::end(kChains), [&](const ChainSpec& spec) { return spec.name == name; })) {
            error = "Unknown or invalid retarget chain: " + name;
            return false;
        }
    }
    double sourceLegs = 0, targetLegs = 0;
    sourceOrigin = At(source, roles[pelvis].source);
    targetOrigin = At(target, roles[pelvis].target);
    for (size_t c = 0; c < chains.size(); ++c) {
        const ChainSpec& spec = kChains[c];
        Chain& chain = chains[c];
        const Value* values = settings ? settings->FindObject(spec.name) : nullptr;
        if (values && (!ReadWeight(*values, "fk", chain.fk) || !ReadWeight(*values, "reach", chain.reach) ||
                       !ReadWeight(*values, "matchSource", chain.matchSource) || !ReadWeight(*values, "orientation", chain.orientation) ||
                       (values->Find("offset") && !text::Vec3Of(values->Find("offset"), chain.offset)))) {
            error = "Invalid weight or offset for chain " + std::string(spec.name);
            return false;
        }
        if (const Value* swivel = values ? values->Find("swivel") : nullptr) {
            if (!spec.limb || !swivel->IsNumber() || !std::isfinite(swivel->AsNumber()) || std::abs(swivel->AsNumber()) > 180) {
                error = "Expected a limb swivel from -180 to 180 degrees for chain " + std::string(spec.name);
                return false;
            }
            chain.swivel = swivel->AsNumber();
        }
        for (size_t k = 0; k < chain.roles.size(); ++k) {
            const size_t j = Index(spec.roles[k]);
            chain.roles[k] = j;
            if (j < roles.size()) roles[j].fk = chain.fk;
        }
        if (!spec.limb) continue;
        const auto [a, b, end, toe] = chain.roles;
        if (a >= roles.size() || b >= roles.size() || end >= roles.size() || !roles[a].Mapped() || !roles[b].Mapped() || !roles[end].Mapped()) continue;
        const Role& ra = roles[a];
        const Role& rb = roles[b];
        const Role& re = roles[end];
        if (!Below(source, rb.source.a, ra.source.a) || !Below(source, re.source.a, rb.source.a) ||
            !Below(target, rb.target, ra.target) || !Below(target, re.target, rb.target)) continue;
        chain.sourceLength = Length(Minus(At(source, ra.source), At(source, rb.source))) + Length(Minus(At(source, rb.source), At(source, re.source)));
        chain.targetLength = Length(Minus(At(target, ra.target), At(target, rb.target))) + Length(Minus(At(target, rb.target), At(target, re.target)));
        if (chain.sourceLength < kEpsilon || chain.targetLength < kEpsilon) continue;
        chain.ik = true;
        chain.toe = toe < roles.size() && roles[toe].Mapped() && Below(target, roles[toe].target, re.target) &&
                    Below(source, roles[toe].source.a, re.source.a);
        if (spec.roles[3]) {
            sourceLegs += chain.sourceLength;
            targetLegs += chain.targetLength;
            const Role& contact = chain.toe ? roles[toe] : re;
            const double sy = At(source, contact.source)[1], ty = At(target, contact.target)[1];
            sourceOrigin[1] = groundFromLeg ? std::min(sourceOrigin[1], sy) : sy;
            targetOrigin[1] = groundFromLeg ? std::min(targetOrigin[1], ty) : ty;
            groundFromLeg = true;
        }
    }
    if (sourceLegs > kEpsilon) hipsScale = targetLegs / sourceLegs;
    if (const Value* scale = request.Find("hipsScale")) {
        if (!scale->IsNumber() || scale->AsNumber() <= 0 || scale->AsNumber() > 100) {
            error = "Hips scale must be greater than zero and at most 100.";
            return false;
        }
        hipsScale = scale->AsNumber();
    }
    inPlace = request.BoolOr("inPlace", false);
    holdGrip = request.BoolOr("holdGrip", false);
    for (const auto& pair : {std::pair{"thigh.L", "thigh.R"}, std::pair{"arm.L", "arm.R"}}) {
        const size_t l = Index(pair.first), r = Index(pair.second);
        if (l == roles.size() || r == roles.size() || !roles[l].Mapped() || !roles[r].Mapped()) continue;
        V3 sr = Minus(At(source, roles[l].source), At(source, roles[r].source));
        V3 tr = Minus(At(target, roles[l].target), At(target, roles[r].target));
        sr[1] = tr[1] = 0;
        if (Length(sr) < kEpsilon || Length(tr) < kEpsilon) continue;
        const double half = std::atan2(Cross(sr, tr)[1], Dot(sr, tr)) / 2;
        basis = {0, std::sin(half), 0, std::cos(half)};
        break;
    }
    // The automatic heading takes the rest hips as neutral. A clip-only
    // skeleton can carry an already turned pose in its rest transforms.
    const Q4 neutralBasis = basis;
    if (const Value* yaw = request.Find("groundYaw")) {
        if (!yaw->IsNumber() || std::abs(yaw->AsNumber()) > 360) {
            error = "Ground yaw must be between -360 and 360 degrees.";
            return false;
        }
        basis = FromEulerDegrees({0, yaw->AsNumber(), 0}, 0);
    }
    const Q4 heading = Mul(basis, Conj(neutralBasis));
    roles[pelvis].align = heading;

    // Align bone directions without moving or rebinding either mesh. Use a
    // matched child on the same chain, or the incoming segment at its tip.
    const bool alignRest = request.BoolOr("alignRest", true);
    for (size_t j = 0; j < roles.size(); ++j) {
        Role& role = roles[j];
        if (!role.Mapped() || j == root || j == pelvis) continue;
        if (alignRest && (names[j] == "hand.L" || names[j] == "hand.R")) {
            if (const auto palm = AlignPalm(j, neutralBasis)) {
                role.align = Mul(heading, *palm);
                continue;
            }
        }
        int32_t other = -1;
        const int32_t parent = skeleton[j].parent;
        for (size_t k = j + 1; k < roles.size(); ++k) {
            if (skeleton[k].parent != static_cast<int32_t>(j) || !roles[k].Mapped() || skeleton[k].twist ||
                !Below(target, roles[k].target, role.target) || !Below(source, roles[k].source.a, role.source.a)) continue;
            other = static_cast<int32_t>(k);
            break;
        }
        if (other < 0 && parent >= 0 && roles[parent].Mapped() && Below(target, role.target, roles[parent].target)) other = parent;
        role.align = heading;
        if (other < 0) continue;
        const Role& otherRole = roles[other];
        const V3 s = Turn(neutralBasis, Minus(At(source, otherRole.source), At(source, role.source)));
        const V3 t = Minus(At(target, otherRole.target), At(target, role.target));
        if (alignRest) role.align = Mul(heading, Align(t, s));
    }
    if (const Value* pose = request.Find("retargetPose")) {
        if (!pose->IsObject()) {
            error = "Retarget pose is an object of joint roles and XYZ degrees.";
            return false;
        }
        for (const auto& [name, value] : pose->AsObject()) {
            const size_t j = Index(name.c_str());
            V3 degrees;
            if (j >= roles.size() || !roles[j].Mapped() || !text::Vec3Of(&value, degrees)) {
                error = "No mapped retarget pose joint or invalid XYZ rotation: " + name;
                return false;
            }
            roles[j].align = Mul(FromEulerDegrees(degrees, 0), roles[j].align);
        }
    }
    if (const Value* grips = request.Find("grips")) {
        if (!grips->IsObject()) {
            error = "Grips are keyed by arm.L or arm.R.";
            return false;
        }
        for (const auto& [name, value] : grips->AsObject()) {
            const auto spec = std::find_if(std::begin(kChains), std::end(kChains), [&](const ChainSpec& c) { return c.name == name; });
            if (spec == std::end(kChains) || name.rfind("arm.", 0) != 0 || !value.IsObject()) {
                error = "Unknown or invalid grip: " + name;
                return false;
            }
            Chain& chain = chains[spec - std::begin(kChains)];
            chain.grip = source.JointIndex(value.StringOr("joint", ""));
            if (!chain.ik || chain.grip < 0 || (value.Find("offset") && !text::Vec3Of(value.Find("offset"), chain.gripOffset))) {
                error = "Map the arm and name its source grip joint with an optional XYZ offset: " + name;
                return false;
            }
        }
    }
    handPose = request.BoolOr("handPose", false);
    if (handPose) {
        if (!chains[kLeftArm].ik || !chains[kRightArm].ik || request.Find("toolGrip") || holdGrip) {
            error = "Copy hand pose needs both mapped arms and a single hand constraint.";
            return false;
        }
        handScale = HandScale();
        const Role& left = roles[chains[kLeftArm].roles[2]];
        const Role& right = roles[chains[kRightArm].roles[2]];
        sourceHands.Bind(from, left.source.a, right.source.a);
        targetHands.Bind(to, left.target, right.target);
        chest = Index("chest");
        if (chest >= roles.size() || !roles[chest].Mapped()) chest = Index("spine");
        if (chest < roles.size() && roles[chest].Mapped()) {
            const Role& top = roles[chest];
            const Role& hips = roles[pelvis];
            const double sourceTorso = Length(Minus(At(source, top.source), At(source, hips.source)));
            const double targetTorso = Length(Minus(At(target, top.target), At(target, hips.target)));
            if (sourceTorso > kEpsilon && targetTorso > kEpsilon) torsoScale = targetTorso / sourceTorso;
        }
    }
    if (const Value* grip = request.Find("toolGrip")) {
        ToolGrip marker;
        if (!grip->IsObject() || !text::Vec3Of(grip->Find("offset"), marker.offset) ||
            !chains[kLeftArm].ik || !chains[kRightArm].ik) {
            error = "A right-hand tool grip needs both mapped arms and an XYZ offset in metres.";
            return false;
        }
        if (const Value* rotation = grip->Find("rotation")) {
            Q4 q{};
            if (!rotation->IsArray() || rotation->AsArray().size() != q.size() ||
                std::any_of(rotation->AsArray().begin(), rotation->AsArray().end(), [](const Value& v) { return !v.IsNumber() || !std::isfinite(v.AsNumber()); })) {
                error = "Tool grip rotation must be an XYZW quaternion.";
                return false;
            }
            for (size_t axis = 0; axis < q.size(); ++axis) q[axis] = rotation->AsArray()[axis].AsNumber();
            if (std::inner_product(q.begin(), q.end(), q.begin(), 0.0) <= kEpsilon) {
                error = "Tool grip rotation cannot be zero.";
                return false;
            }
            marker.rotation = Unit(q);
        }
        toolGrip = marker;
    }
    return true;
}

V3 ClipTransfer::Contact(const std::vector<double>& world, const Chain& chain) const {
    if (chain.grip >= 0) {
        const Q4 rotation = TurnOf(&world[chain.grip * 16]);
        return Plus(At(world, chain.grip), Turn(rotation, chain.gripOffset));
    }
    return At(world, roles[chain.roles[chain.toe ? 3 : 2]].source);
}

V3 ClipTransfer::HandMidpointGoal(const std::vector<double>& world, const V3& targetHips, const Q4& targetHipTurn,
                                 const V3& targetChest) const {
    const Role& hips = roles[pelvis];
    const V3 sourceHips = At(world, hips.source);
    const V3 middle = Mix(At(world, roles[chains[kLeftArm].roles[2]].source), At(world, roles[chains[kRightArm].roles[2]].source), 0.5);
    const V3 fromHips = Minus(middle, sourceHips);
    const Q4 turn = Mul(Mul(targetHipTurn, basis), Conj(Rotation(world, hips.source)));
    if (chest >= roles.size() || !roles[chest].Mapped()) return Plus(targetHips, Scale(Turn(turn, fromHips), hipsScale));
    const V3 torso = Minus(At(world, roles[chest].source), sourceHips);
    const double lengthSquared = Dot(torso, torso);
    if (lengthSquared <= kEpsilon) return Plus(targetHips, Scale(Turn(turn, fromHips), torsoScale));
    const double height = Dot(fromHips, torso) / lengthSquared;
    const V3 across = Minus(fromHips, Scale(torso, height));
    return Plus(Mix(targetHips, targetChest, height), Scale(Turn(turn, across), torsoScale));
}

V3 ClampToReach(const V3& point, const V3& center, double radius) {
    const V3 delta = Minus(point, center);
    const double distance = Length(delta);
    return distance > radius ? Plus(center, Scale(delta, radius / distance)) : point;
}

V3 SharedReach(const V3& wanted, const V3& leftCenter, double leftReach, const V3& rightCenter, double rightReach) {
    const V3 separation = Minus(rightCenter, leftCenter);
    const double distance = Length(separation);
    if (distance > leftReach + rightReach) {
        const double share = (distance + leftReach - rightReach) / (2 * distance);
        return Plus(leftCenter, Scale(separation, share));
    }
    V3 position = wanted, leftCorrection{}, rightCorrection{};
    for (int iteration = 0; iteration < 20; ++iteration) {
        const V3 left = Plus(position, leftCorrection);
        const V3 onLeft = ClampToReach(left, leftCenter, leftReach);
        leftCorrection = Minus(left, onLeft);
        const V3 right = Plus(onLeft, rightCorrection);
        position = ClampToReach(right, rightCenter, rightReach);
        rightCorrection = Minus(right, position);
        if (Length(Minus(position, onLeft)) < 1e-5) break;
    }
    // At a tangency, use the known reachable point on the line of centers
    // to finish the projection to the boundary in a bounded number of steps.
    if (Length(Minus(position, leftCenter)) > leftReach + 1e-5 && distance > kEpsilon) {
        const double at = (std::max(0.0, distance - rightReach) + std::min(distance, leftReach)) * 0.5;
        const V3 inside = Plus(leftCenter, Scale(separation, at / distance));
        double lo = 0, hi = 1;
        for (int iteration = 0; iteration < 20; ++iteration) {
            const double mid = (lo + hi) * 0.5;
            const V3 sample = Mix(inside, position, mid);
            if (Length(Minus(sample, leftCenter)) <= leftReach && Length(Minus(sample, rightCenter)) <= rightReach) lo = mid;
            else hi = mid;
        }
        position = Mix(inside, position, lo);
    }
    return position;
}

void ClipTransfer::Solve(const std::vector<double>& world, uint32_t frame, std::vector<double>& places, std::vector<double>& turns) {
    const Role& hips = roles[pelvis];
    V3 removed{};
    if (inPlace) {
        const Role& motion = root < roles.size() && roles[root].Mapped() ? roles[root] : hips;
        removed = Turn(basis, Minus(At(world, motion.source), At(source, motion.source)));
        removed[1] = 0;
    }
    std::vector<Q4> targetTurns(target.joints.size(), kIdentity);
    std::vector<V3> targetPlaces(target.joints.size());
    for (size_t j = 0; j < target.joints.size(); ++j) {
        const int32_t p = target.joints[j].parent;
        const Q4 parentTurn = p < 0 ? kIdentity : targetTurns[p];
        const V3 parentPlace = p < 0 ? V3{} : targetPlaces[p];
        const V3 restParent = p < 0 ? V3{} : At(target, p);
        V3 localPlace = Minus(At(target, static_cast<int32_t>(j)), restParent);
        Q4 localTurn = kIdentity;
        const int32_t mapped = roleOfJoint[j];
        if (mapped >= 0) {
            const Role& role = roles[mapped];
            const Q4 desired = Mul(SourceTurn(Rotation(world, role.source)), role.align);
            localTurn = MixTurn(kIdentity, Mul(Conj(parentTurn), desired), role.fk);
            if (static_cast<size_t>(mapped) == pelvis || static_cast<size_t>(mapped) == root) {
                const V3 motion = Turn(basis, Minus(At(world, role.source), At(source, role.source)));
                V3 desiredAt = Plus(At(target, static_cast<int32_t>(j)), Scale(Minus(motion, removed), hipsScale));
                if (groundFromLeg && static_cast<size_t>(mapped) == pelvis) {
                    desiredAt[1] = targetOrigin[1] + hipsScale * (At(world, role.source)[1] - sourceOrigin[1]);
                }
                localPlace = Turn(Conj(parentTurn), Minus(desiredAt, parentPlace));
            }
        }
        targetTurns[j] = Mul(parentTurn, localTurn);
        targetPlaces[j] = Plus(parentPlace, Turn(parentTurn, localPlace));
        std::copy(localTurn.begin(), localTurn.end(), &turns[j * 4]);
        std::copy(localPlace.begin(), localPlace.end(), &places[j * 3]);
    }

    std::array<anim::IKLimb, std::size(kChains)> limbs{};
    std::array<V3, std::size(kChains)> goals{}, sourceGoals{};
    // The contact (the toe when mapped) from the end joint once the end
    // joint takes its solved turn.
    const auto contactFromEnd = [&](const Chain& chain, Q4& endTurn) {
        const Role& tip = roles[chain.roles[2]];
        const Role& contact = roles[chain.roles[chain.toe ? 3 : 2]];
        const Q4 desiredTurn = Mul(SourceTurn(Rotation(world, tip.source)), tip.align);
        endTurn = MixTurn(targetTurns[tip.target], desiredTurn, chain.orientation);
        const V3 pivot = Minus(targetPlaces[contact.target], targetPlaces[tip.target]);
        return Turn(Mul(endTurn, Conj(targetTurns[tip.target])), pivot);
    };
    const auto contactGoal = [&](const Chain& chain) {
        const Role& start = roles[chain.roles[0]];
        const V3 sourceContact = Contact(world, chain);
        const double scale = chain.targetLength / chain.sourceLength;
        V3 proportional;
        if (chain.toe && chain.grip < 0) {
            // Scale the source's reach to the ankle, not to the toe, and
            // hang the target's own foot from that ankle. The knee keeps
            // the source's bend when the feet are a different share of
            // the leg: scaling a long source foot's toe and hanging a
            // short foot from it puts the ankle out of reach and locks
            // the knee straight.
            const V3 ankle = Turn(basis, Minus(At(world, roles[chain.roles[2]].source), At(world, start.source)));
            Q4 unused{};
            proportional = Plus(Plus(targetPlaces[start.target], Scale(ankle, scale)), contactFromEnd(chain, unused));
        } else {
            const V3 stretch = Turn(basis, Minus(sourceContact, At(world, start.source)));
            proportional = Plus(targetPlaces[start.target], Scale(stretch, scale));
        }
        const V3 absolute = Minus(SourcePoint(sourceContact), removed);
        return Plus(Mix(proportional, absolute, chain.matchSource), chain.offset);
    };
    const auto endGoal = [&](const Chain& chain, const V3& goal, Q4& endTurn) {
        const Role& contact = roles[chain.roles[chain.toe ? 3 : 2]];
        const V3 fromEnd = contactFromEnd(chain, endTurn);
        const V3 reach = Mix(targetPlaces[contact.target], goal, chain.reach);
        return Minus(reach, fromEnd);
    };

    // An absolute ankle goal can require the pelvis to move before either
    // leg is bent. Project the smallest change into the legs' shared reach.
    std::array<V3, 2> centers{};
    std::array<double, 2> radii{};
    for (size_t c = 0; c < centers.size(); ++c) {
        const Chain& leg = chains[kFirstLeg + c];
        const double weight = leg.ik ? leg.matchSource * leg.reach : 0;
        if (weight <= kEpsilon) continue;
        Q4 unused{};
        const V3 delta = Minus(endGoal(leg, contactGoal(leg), unused), targetPlaces[roles[leg.roles[0]].target]);
        centers[c] = Scale(delta, 1 / weight);
        radii[c] = std::max(kEpsilon, leg.targetLength - 0.002) / weight;
    }
    V3 adjustment{};
    if (radii[0] && radii[1]) {
        adjustment = SharedReach({}, centers[0], radii[0], centers[1], radii[1]);
    } else if (radii[0] || radii[1]) {
        const size_t side = radii[0] ? 0 : 1;
        adjustment = ClampToReach({}, centers[side], radii[side]);
    }
    if (Length(adjustment) > kEpsilon) {
        const int32_t parent = target.joints[hips.target].parent;
        const V3 local = Turn(parent < 0 ? kIdentity : Conj(targetTurns[parent]), adjustment);
        for (size_t axis = 0; axis < 3; ++axis) places[hips.target * 3 + axis] += local[axis];
        std::vector<bool> moves(target.joints.size(), false);
        for (size_t j = hips.target; j < target.joints.size(); ++j) {
            const int32_t p = target.joints[j].parent;
            moves[j] = j == static_cast<size_t>(hips.target) || (p >= 0 && moves[p]);
            if (moves[j]) targetPlaces[j] = Plus(targetPlaces[j], adjustment);
        }
    }
    for (size_t c = 0; c < chains.size(); ++c) {
        if (!chains[c].ik) continue;
        goals[c] = contactGoal(chains[c]);
        sourceGoals[c] = Minus(SourcePoint(Contact(world, chains[c])), removed);
    }
    const Chain& left = chains[kLeftArm];
    const Chain& right = chains[kRightArm];
    const bool pair = handPose && left.reach > 0 && right.reach > 0;
    V3 sourceSpan{};
    std::optional<double> handSourceGap;
    if (handPose) {
        sourceSpan = Minus(At(world, roles[left.roles[2]].source), At(world, roles[right.roles[2]].source));
        handSourceGap = sourceHands.Gap(world, sourceSpan);
    }
    const auto placePair = [&](const V3& wanted, const V3& span) {
        const V3 leftCenter = Minus(targetPlaces[roles[left.roles[0]].target], span);
        const V3 rightCenter = targetPlaces[roles[right.roles[0]].target];
        goals[kRightArm] = SharedReach(wanted, leftCenter, left.targetLength, rightCenter, right.targetLength);
        goals[kLeftArm] = Plus(goals[kRightArm], span);
    };
    if (pair || (holdGrip && !toolGrip && left.ik && right.ik && left.reach > 0 && right.reach > 0)) {
        V3 span = Turn(basis, Minus(Contact(world, left), Contact(world, right)));
        V3 wanted = Mix(Minus(goals[kLeftArm], span), goals[kRightArm], 0.5);
        if (pair) {
            const V3 top = chest < roles.size() && roles[chest].Mapped() ? targetPlaces[roles[chest].target] : targetPlaces[hips.target];
            const V3 midpoint = HandMidpointGoal(world, targetPlaces[hips.target], targetTurns[hips.target], top);
            span = Scale(Turn(basis, sourceSpan), handScale);
            const V3 offset = Mix(left.offset, right.offset, 0.5);
            wanted = Plus(Minus(midpoint, Scale(span, 0.5)), offset);
        }
        placePair(wanted, span);
    }
    const auto makeLimb = [&](size_t c, std::optional<V3> resolved = std::nullopt) {
        const Chain& chain = chains[c];
        if (!chain.ik || chain.reach <= 0) return;
        const Role& start = roles[chain.roles[0]];
        const Role& mid = roles[chain.roles[1]];
        const Role& tip = roles[chain.roles[2]];
        Q4 endTurn{};
        V3 endPoint = endGoal(chain, goals[c], endTurn);
        if (resolved) endPoint = *resolved;
        const V3 axis = Minus(endPoint, targetPlaces[start.target]);
        const V3 upper = Minus(At(world, mid.source), At(world, start.source));
        V3 bend = Turn(basis, upper);
        if ((handPose && (c == kLeftArm || c == kRightArm)) || (toolGrip && c == kLeftArm)) {
            // The pin fixes the wrist, so the elbow can rotate about the
            // shoulder-to-grip axis. Preserve the two authored arm directions
            // together instead of making the upper arm carry all the motion.
            const V3 lower = Minus(At(world, tip.source), At(world, mid.source));
            const double up = Length(upper) * Length(Minus(targetPlaces[mid.target], targetPlaces[start.target]));
            const double low = Length(lower) * Length(Minus(At(target, tip.target), At(target, mid.target)));
            if (up > kEpsilon && low > kEpsilon) {
                const V3 jointBend = Turn(basis, Minus(Scale(upper, 1 / up), Scale(lower, 1 / low)));
                if (Length(Cross(axis, jointBend)) > kEpsilon) bend = jointBend;
            }
        }
        const double axisLength = Length(axis);
        if (chain.swivel != 0 && axisLength > kEpsilon) {
            double sine, cosine;
            DetSinCos(chain.swivel / 720.0, sine, cosine);
            const V3 imaginary = Scale(axis, sine / axisLength);
            bend = Turn({imaginary[0], imaginary[1], imaginary[2], cosine}, bend);
        }
        const V3 pole = Plus(targetPlaces[start.target], bend);
        auto& limb = limbs[c];
        limb.root = start.target;
        limb.mid = mid.target;
        limb.end = tip.target;
        limb.orientEnd = true;
        std::copy(endPoint.begin(), endPoint.end(), limb.target);
        std::copy(pole.begin(), pole.end(), limb.pole);
        std::copy(endTurn.begin(), endTurn.end(), limb.endTurn);
    };
    const bool supportGoal = toolGrip.has_value() || (handPose && !pair);
    for (size_t c = 0; c < chains.size(); ++c) if (!supportGoal || c != kLeftArm) makeLimb(c);
    const bool surfacePair = pair && handSourceGap.has_value() && targetHands.Available();
    const std::vector<double> initialTurns = surfacePair ? turns : std::vector<double>{};
    anim::SolveLimbs(target, limbs.data(), limbs.size(), places, turns);
    std::vector<double> result;
    if (surfacePair) {
        const Role& l = roles[left.roles[2]];
        const Role& r = roles[right.roles[2]];
        const double reach = std::min(left.reach, right.reach);
        // Wrist seam vertices blend with the forearm, so a wrist translation
        // alone can slightly under-correct them. Recheck at full IK reach.
        const size_t attempts = reach == 1 ? 3 : 1;
        for (size_t attempt = 0; attempt < attempts; ++attempt) {
            auto posedTurns = turns;
            ApplyTwists(target, posedTurns);
            WorldFromLocal(target, places, posedTurns, result);
            const V3 rightAt = At(result, r.target);
            const V3 span = Minus(At(result, l.target), rightAt);
            const auto targetGap = targetHands.Gap(result, span);
            if (!targetGap) break;
            const double length = Length(span);
            const double lower = -std::min(length * 0.8, palmLength);
            const double delta = std::clamp(HandGapGoal(*handSourceGap) - *targetGap, lower, palmLength);
            if (std::abs(delta) < 0.0001) break;
            const V3 move = Scale(span, reach * delta / length);
            placePair(Minus(rightAt, Scale(move, 0.5)), Plus(span, move));
            // Only these two chains change. Keep the foot solves and start
            // the arms again from their FK pose.
            for (size_t side : {kLeftArm, kRightArm}) {
                makeLimb(side, goals[side]);
                for (size_t i = 0; i < 3; ++i) {
                    const size_t joint = static_cast<size_t>(roles[chains[side].roles[i]].target);
                    std::copy_n(initialTurns.begin() + joint * 4, 4, turns.begin() + joint * 4);
                }
            }
            anim::SolveLimbs(target, &limbs[kLeftArm], 2, places, turns);
        }
    } else if (supportGoal) {
        // Take the marker from the solved holding wrist, including any
        // right-arm IK or FK adjustment. The support arm cannot move it.
        WorldFromLocal(target, places, turns, result);
        const int32_t wrist = roles[right.roles[2]].target;
        const int32_t support = roles[left.roles[2]].target;
        const Q4 holding = TurnOf(&result[wrist * 16]);
        std::optional<Q4> authoredTurn;
        if (toolGrip) {
            goals[kLeftArm] = Plus(At(result, wrist), Turn(holding, toolGrip->offset));
            if (toolGrip->rotation) authoredTurn = Mul(holding, *toolGrip->rotation);
        } else {
            const Role& holdingRole = roles[right.roles[2]];
            const Role& supportRole = roles[left.roles[2]];
            const Q4 sourceHold = Mul(SourceTurn(Rotation(world, holdingRole.source)), holdingRole.align);
            const Q4 correction = Mul(holding, Conj(sourceHold));
            authoredTurn = Mul(correction, Mul(SourceTurn(Rotation(world, supportRole.source)), supportRole.align));
            const V3 span = Scale(Turn(Mul(correction, basis), sourceSpan), handScale);
            goals[kLeftArm] = Plus(Plus(At(result, wrist), span), left.offset);
        }
        if (left.reach > 0) {
            targetPlaces[support] = At(result, support);
            targetTurns[support] = TurnOf(&result[support * 16]);
            makeLimb(kLeftArm);
            auto& limb = limbs[kLeftArm];
            if (authoredTurn) {
                const Q4 endTurn = MixTurn(targetTurns[support], *authoredTurn, left.orientation);
                std::copy(endTurn.begin(), endTurn.end(), limb.endTurn);
            }
            anim::SolveLimbs(target, &limb, 1, places, turns);
        }
    }
    std::vector<double> finalTurns = turns;
    ApplyTwists(target, finalTurns);
    WorldFromLocal(target, places, finalTurns, result);
    Measure(world, result, goals, sourceGoals, frame, handSourceGap);
}

void ClipTransfer::Measure(const std::vector<double>& sourceWorld, const std::vector<double>& targetWorld,
                           const std::array<V3, std::size(kChains)>& goals,
                           const std::array<V3, std::size(kChains)>& sourceGoals, uint32_t frame,
                           std::optional<double> handSourceGap) {
    for (size_t c = 0; c < chains.size(); ++c) {
        Chain& chain = chains[c];
        if (!chain.ik) continue;
        const size_t contact = chain.roles[chain.toe ? 3 : 2];
        chain.sourceContacts.push_back(Contact(sourceWorld, chain));
        chain.targetContacts.push_back(At(targetWorld, roles[contact].target));
        const double mm = Length(Minus(chain.targetContacts.back(), goals[c])) * 1000;
        chain.errors.push_back(mm);
        chain.sourceErrors.push_back(Length(Minus(chain.targetContacts.back(), sourceGoals[c])) * 1000);
        chain.totalError += mm;
        if (mm > chain.maxError) {
            chain.maxError = mm;
            chain.worstFrame = frame;
        }
    }
    const Chain& left = chains[kLeftArm];
    const Chain& right = chains[kRightArm];
    if (left.ik && right.ik) {
        const Role& l = roles[left.roles[2]];
        const Role& r = roles[right.roles[2]];
        const V3 srcSpan = handPose ? Scale(Minus(At(sourceWorld, l.source), At(sourceWorld, r.source)), handScale)
            : Minus(left.sourceContacts.back(), right.sourceContacts.back());
        const V3 dstSpan = handPose ? Minus(At(targetWorld, l.target), At(targetWorld, r.target))
            : Minus(left.targetContacts.back(), right.targetContacts.back());
        handSpanErrors.push_back(std::abs(Length(dstSpan) - Length(srcSpan)) * 1000);
        // Use the holding hand's frame. A fixed tool socket rotation applies
        // equally to both vectors and leaves the distance unchanged.
        const Q4 srcFrame = SourceTurn(Rotation(sourceWorld, r.source));
        const Q4 dstFrame = Mul(TurnOf(&targetWorld[r.target * 16]), Conj(r.align));
        const V3 expectedGrip = Turn(Conj(srcFrame), Turn(basis, srcSpan));
        const V3 actualGrip = Turn(Conj(dstFrame), dstSpan);
        gripFrameErrors.push_back(Length(Minus(actualGrip, expectedGrip)) * 1000);
        if (handPose) {
            const double length = Length(actualGrip) * Length(expectedGrip);
            const double degrees = std::atan2(Length(Cross(actualGrip, expectedGrip)), Dot(actualGrip, expectedGrip)) * 180 / std::acos(-1.0);
            handDirectionErrors.push_back(length > kEpsilon ? Value::MakeNumber(degrees) : Value{});
            const int32_t hip = roles[pelvis].target;
            const V3 hipsAt = At(targetWorld, hip);
            const V3 top = chest < roles.size() && roles[chest].Mapped() ? At(targetWorld, roles[chest].target) : hipsAt;
            const V3 ideal = HandMidpointGoal(sourceWorld, hipsAt, TurnOf(&targetWorld[hip * 16]), top);
            const V3 middle = Mix(At(targetWorld, l.target), At(targetWorld, r.target), 0.5);
            handMidpointErrors.push_back(Value::MakeNumber(Length(Minus(middle, ideal)) * 1000));
            const auto targetGap = targetHands.Gap(targetWorld, dstSpan);
            sourceHandGaps.push_back(handSourceGap ? Value::MakeNumber(*handSourceGap * 1000) : Value{});
            targetHandGaps.push_back(targetGap ? Value::MakeNumber(*targetGap * 1000) : Value{});
            handContactErrors.push_back(handSourceGap && targetGap ? Value::MakeNumber(std::abs(*targetGap - HandGapGoal(*handSourceGap)) * 1000) : Value{});
        }
    }
}

std::vector<Value> PlantDrift(const Chain& chain, double floor, double fps) {
    const auto& source = chain.sourceContacts;
    const auto& target = chain.targetContacts;
    std::vector<Value> drift(source.size());
    size_t start = 0;
    const auto record = [&](size_t end) {
        if (end < start + 3) return;
        for (size_t k = start; k < end; ++k)
            drift[k] = Value::MakeNumber(Length(Minus(target[k], target[start])) * 1000);
    };
    for (size_t f = 0; f < source.size(); ++f) {
        const bool low = source[f][1] <= floor + 0.015;
        const bool still = f == 0 || Length(Minus(source[f], source[f - 1])) * fps < 0.03;
        if (low && still) continue;
        record(f);
        start = low ? f : f + 1;
    }
    record(source.size());
    return drift;
}

Value ClipTransfer::Report(const Clip& clip, const std::vector<std::string>& missing, bool inspect) const {
    std::vector<std::pair<std::string, Value>> mapped;
    for (size_t j = 0; j < roles.size(); ++j) {
        const Role& role = roles[j];
        if (!role.Mapped()) continue;
        mapped.emplace_back(names[j], Value::MakeObject({
            {"source", Value::MakeString(source.joints[role.source.a].name)},
            {"target", Value::MakeString(target.joints[role.target].name)},
        }));
    }
    std::vector<std::pair<std::string, Value>> chainRows;
    for (size_t c = 0; c < chains.size(); ++c) {
        const Chain& chain = chains[c];
        std::vector<std::pair<std::string, Value>> row = {
            {"ik", Value::MakeBool(chain.ik)},
            {"fk", Value::MakeNumber(chain.fk)},
            {"reach", Value::MakeNumber(chain.reach)},
            {"matchSource", Value::MakeNumber(chain.matchSource)},
            {"orientation", Value::MakeNumber(chain.orientation)},
            {"swivel", Value::MakeNumber(chain.swivel)},
        };
        std::vector<Value> chainJoints;
        for (size_t j : chain.roles) if (j < roles.size() && roles[j].Mapped()) chainJoints.push_back(Value::MakeString(names[j]));
        row.emplace_back("roles", Value::MakeArray(std::move(chainJoints)));
        if (!inspect && chain.ik) {
            row.emplace_back("meanMm", Value::MakeNumber(chain.totalError / clip.frames));
            row.emplace_back("maxMm", Value::MakeNumber(chain.maxError));
            row.emplace_back("worstFrame", Value::MakeNumber(chain.worstFrame));
            std::vector<Value> errors;
            errors.reserve(chain.errors.size());
            for (double mm : chain.errors) errors.push_back(Value::MakeNumber(mm));
            row.emplace_back("errorMm", Value::MakeArray(std::move(errors)));
            std::vector<Value> sourceErrors;
            sourceErrors.reserve(chain.sourceErrors.size());
            for (double mm : chain.sourceErrors) sourceErrors.push_back(Value::MakeNumber(mm));
            row.emplace_back("sourceErrorMm", Value::MakeArray(std::move(sourceErrors)));
            if (kChains[c].roles[3]) row.emplace_back("plantDriftMm", Value::MakeArray(PlantDrift(chain, sourceOrigin[1], clip.fps)));
        }
        chainRows.emplace_back(kChains[c].name, Value::MakeObject(std::move(row)));
    }
    std::vector<Value> missed;
    for (const std::string& name : missing) missed.push_back(Value::MakeString(name));
    std::vector<Value> span;
    for (double mm : handSpanErrors) span.push_back(Value::MakeNumber(mm));
    std::vector<Value> gripFrame;
    for (double mm : gripFrameErrors) gripFrame.push_back(Value::MakeNumber(mm));
    return Value::MakeObject({
        {"clip", Value::MakeString(clip.name)}, {"fps", Value::MakeNumber(clip.fps)}, {"frames", Value::MakeNumber(clip.frames)},
        {"hipsScale", Value::MakeNumber(hipsScale)}, {"joints", Value::MakeObject(std::move(mapped))},
        {"chains", Value::MakeObject(std::move(chainRows))}, {"missing", Value::MakeArray(std::move(missed))},
        {"handSpanErrorMm", Value::MakeArray(std::move(span))},
        {"handDirectionErrorDeg", Value::MakeArray(handDirectionErrors)},
        {"handMidpointErrorMm", Value::MakeArray(handMidpointErrors)},
        {"sourceHandGapMm", Value::MakeArray(sourceHandGaps)},
        {"targetHandGapMm", Value::MakeArray(targetHandGaps)},
        {"handContactErrorMm", Value::MakeArray(handContactErrors)},
        {"gripFrameErrorMm", Value::MakeArray(std::move(gripFrame))},
    });
}

void AddKey(Track& track, const double* values, size_t count) {
    double sign = 1;
    if (count == 4 && !track.keys.empty()) {
        const auto previous = track.keys.end() - 4;
        if (std::inner_product(previous, track.keys.end(), values, 0.0) < 0) sign = -1;
    }
    for (size_t i = 0; i < count; ++i) track.keys.push_back(static_cast<float>(values[i] * sign));
}

// Preserve all keys on an equivalent rig, including translations on helper
// joints. A uniformly scaled rig has the same motion in proportionate mode.
double ExactScale(const ClipTransfer& transfer, const Value& request) {
    const Rig& source = transfer.source;
    const Rig& target = transfer.target;
    if (transfer.inPlace || transfer.holdGrip || transfer.toolGrip || transfer.handPose || request.Find("retargetPose") || request.Find("grips") || request.Find("groundYaw") ||
        request.Find("sourceMap") || request.Find("targetMap") || source.joints.size() != target.joints.size()) return 0;
    const V3 sr = At(source, 0), tr = At(target, 0);
    size_t furthest = 0;
    double height = 0;
    for (size_t j = 1; j < source.joints.size(); ++j) {
        const double distance = Length(Minus(At(source, static_cast<int32_t>(j)), sr));
        if (distance > height) {
            furthest = j;
            height = distance;
        }
    }
    if (height < kEpsilon) return 0;
    const double scale = Length(Minus(At(target, static_cast<int32_t>(furthest)), tr)) / height;
    if (scale < kEpsilon || std::abs(scale - transfer.hipsScale) > 1e-5) return 0;
    for (const Chain& chain : transfer.chains) {
        if (chain.fk != 1 || Length(chain.offset) > kEpsilon) return 0;
        if (chain.ik && (chain.reach != 1 || chain.orientation != 1 || chain.swivel != 0 || (std::abs(scale - 1) > 1e-5 && chain.matchSource != 0))) return 0;
    }
    for (size_t j = 0; j < source.joints.size(); ++j) {
        const Joint& a = source.joints[j];
        const Joint& b = target.joints[j];
        if (a.name != b.name || a.parent != b.parent || a.bend != b.bend || a.twistShare != b.twistShare ||
            source.IndexOfJoint(a.twistFrom) != target.IndexOfJoint(b.twistFrom)) return 0;
        const V3 s = Minus(At(source, static_cast<int32_t>(j)), sr);
        const V3 t = Minus(At(target, static_cast<int32_t>(j)), tr);
        if (Length(Minus(Scale(s, scale), t)) > 1e-6) return 0;
    }
    return scale;
}

void CopyExact(ClipTransfer& transfer, const Clip& source, Clip& target, double scale) {
    target.rotations = source.rotations;
    target.translations = source.translations;
    const V3 origin = Minus(At(transfer.target, 0), Scale(At(transfer.source, 0), scale));
    for (Track& track : target.translations) {
        const bool root = transfer.target.joints[track.joint].parent < 0;
        for (size_t k = 0; k < track.keys.size(); ++k)
            track.keys[k] = static_cast<float>(track.keys[k] * scale + (root ? origin[k % 3] : 0));
    }
    for (uint32_t frame = 0; frame < source.frames; ++frame) {
        const auto src = PoseFrame(transfer.source, &source, frame);
        const auto dst = PoseFrame(transfer.target, &target, frame);
        std::array<V3, std::size(kChains)> goals{};
        for (size_t c = 0; c < transfer.chains.size(); ++c) {
            const Chain& chain = transfer.chains[c];
            if (chain.ik) goals[c] = Plus(origin, Scale(transfer.Contact(src, chain), scale));
        }
        transfer.Measure(src, dst, goals, goals, frame);
    }
}

} // namespace

bool RetargetClip(const MeshData& source, const MeshData& target, const Value& request, bool inspect,
                  std::shared_ptr<const Clip>& clip, std::string& report, std::string& error) {
    const Rig* sr = source.GetRig();
    const Rig* tr = target.GetRig();
    if (!request.IsObject() || !sr || !tr || sr->joints.empty() || tr->joints.empty()) {
        error = "Retargeting needs a source and target skeleton.";
        return false;
    }
    const std::string name = request.StringOr("clip", "");
    const Clip* input = sr->FindClip(name);
    if (!input || input->frames == 0) {
        error = "No source clip named " + name;
        return false;
    }
    auto baked = std::make_shared<Clip>();
    baked->name = request.StringOr("name", name);
    if (!IsLayerName(baked->name) || tr->FindKeyed(baked->name)) {
        error = "Use a valid clip name that does not name a keyed clip.";
        return false;
    }
    baked->fps = input->fps;
    baked->frames = input->frames;
    baked->loop = request.BoolOr("loop", input->loop);
    baked->markers = input->markers;
    ClipTransfer transfer{*sr, *tr};
    std::vector<std::string> missing;
    if (!transfer.Setup(source, target, request, missing, error)) return false;
    const double exact = inspect ? 0 : ExactScale(transfer, request);
    if (exact > 0) {
        CopyExact(transfer, *input, *baked, exact);
        clip = baked;
    } else if (!inspect) {
        for (size_t j = 0; j < transfer.roleOfJoint.size(); ++j) {
            const int32_t role = transfer.roleOfJoint[j];
            if (role < 0) continue;
            baked->rotations.push_back({static_cast<int32_t>(j), {}});
            if (static_cast<size_t>(role) == transfer.pelvis || static_cast<size_t>(role) == transfer.root)
                baked->translations.push_back({static_cast<int32_t>(j), {}});
        }
        const size_t sample = baked->rotations.size() * 4 + baked->translations.size() * 3;
        if (sample > kMaxKeys / baked->frames) {
            error = "Retargeted clip exceeds 20000000 key values.";
            return false;
        }
        for (auto& track : baked->rotations) track.keys.reserve(static_cast<size_t>(baked->frames) * 4);
        for (auto& track : baked->translations) track.keys.reserve(static_cast<size_t>(baked->frames) * 3);
        std::vector<double> places(tr->joints.size() * 3), turns(tr->joints.size() * 4);
        for (uint32_t frame = 0; frame < baked->frames; ++frame) {
            transfer.Solve(PoseFrame(*sr, input, frame), frame, places, turns);
            for (auto& track : baked->rotations) AddKey(track, &turns[track.joint * 4], 4);
            for (auto& track : baked->translations) AddKey(track, &places[track.joint * 3], 3);
        }
        clip = baked;
    }
    report = json::Stringify(transfer.Report(*baked, missing, inspect));
    return true;
}

std::string RetargetProfiles(const MeshData& mesh) {
    Value settings;
    const Rig* rig = mesh.GetRig();
    if (!rig || !json::Parse(rig->settings, settings)) return "{}";
    const Value* profiles = settings.FindObject("clipRetarget");
    if (!profiles) return "{}";
    std::vector<std::pair<std::string, Value>> current;
    for (const auto& [name, profile] : profiles->AsObject()) if (rig->FindClip(name)) current.emplace_back(name, profile);
    return json::Stringify(Value::MakeObject(std::move(current)));
}

bool AddRetargetedClip(const MeshData& mesh, std::shared_ptr<const Clip> clip, const Value& request, const std::string& report,
                       OpOutcome& out, std::string& error) {
    const Rig* old = mesh.GetRig();
    if (!old || !clip || !mesh.WornFrom().empty() || old->FindKeyed(clip->name)) {
        error = "Retarget clips on the rig that owns them. Use a new name for a keyed clip.";
        return false;
    }
    auto rig = std::make_shared<Rig>(*old);
    const auto found = std::find_if(rig->clips.begin(), rig->clips.end(), [&](const auto& c) { return c->name == clip->name; });
    if (found == rig->clips.end()) rig->clips.push_back(clip);
    // Run again over a clip, the retarget keeps the clip's edit (Retime,
    // Layers: anim/ClipEdit.h) over the new keys.
    else *found = (*found)->edit ? anim::WithEdit(*rig, clip, (*found)->edit) : clip;
    // The recipe travels with the document's rig settings. Baked keys
    // still work by themselves when the source or comparison node is away.
    if (!request.StringOr("sourceNode", "").empty()) {
        Value oldSettings, oldProfiles;
        json::Parse(old->settings, oldSettings);
        json::Parse(RetargetProfiles(mesh), oldProfiles);
        auto profiles = oldProfiles.AsObject();
        auto settings = oldSettings.AsObject();
        const auto replace = [](auto& rows, const std::string& key, Value value) {
            rows.erase(std::remove_if(rows.begin(), rows.end(), [&](const auto& row) { return row.first == key; }), rows.end());
            rows.emplace_back(key, std::move(value));
        };
        auto profile = request.AsObject();
        replace(profile, "name", Value::MakeString(clip->name));
        replace(profiles, clip->name, Value::MakeObject(std::move(profile)));
        replace(settings, "clipRetarget", Value::MakeObject(std::move(profiles)));
        rig->settings = json::Stringify(Value::MakeObject(std::move(settings)));
    }
    auto replacement = std::make_shared<MeshData>(mesh);
    replacement->SetRig(std::move(rig));
    out.op = "retargetClip";
    out.label = "Retarget " + clip->name;
    out.edit = out.geometry = true;
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    out.replacement = std::move(replacement);
    out.factsJson = "\"retarget\":" + report;
    return true;
}

} // namespace magerie::mesh
