// The Skeleton editor's Animate view (docs/design/3d-rig-controls.md,
// posing stages 1 and 2): rotating the bones needs rig controls and IK
// handles. With posing on, the skeleton shows its pose: the kept pose
// (mesh/anim/Pose.h), or the live pose a drag
// sets over it. The joints are not drawn; the rig controls are
// (mesh/controls), left blue, right red, centre yellow, the picked one
// white: a circle on each joint, a limb in IK its square on the hand or
// foot and its pole (a sphere, a faint line to the elbow or knee) in place
// of its joints' circles, a gear past each hand. The face, props, extras
// (joints the template does not name) and hands (the fingers' own circles)
// groups are hidden by default; the bones show as thin lines. The glass
// body is skinned with the pose, joint by joint name.

// A click on a joint's circle picks the joint, on a square, pole or gear
// that control; on the body the limb's square when the joint carrying most
// of the face clicked is in an IK limb, else that joint (the nearest above
// it with a circle shown); on nothing, lets go. With a joint picked, Rotate
// sits in the joint's own frame (its orient, as posed; level with the world
// for a world-frame control such as the root) and Move in the world's, for
// a control that moves (the root, the body). With a square picked, Move and
// Rotate pose it; a pole moves. A press on a square or pole drags it in the
// view's plane at once. A drag poses: the Skeleton node's live pose while
// it runs, so every wearer bends at once, and on release one pose op on the
// skeleton's engine carrying the template's controls (one step; its wearers
// wear it again in that step) and the live pose cleared. The card's sliders
// (a foot's roll, a hand's curl) go through PoseControl the same way.
// Escape mid-drag puts the pose back.

#include "elements/MeshViewElement.h"

#include "json/Json.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshNav.h"
#include "mesh/MeshPick.h"
#include "mesh/MeshRegistry.h"
#include "mesh/MeshRig.h"
#include "mesh/anim/ClipEdit.h"
#include "mesh/anim/Keys.h"
#include "mesh/anim/LivePose.h"
#include "mesh/anim/Pose.h"
#include "renderer/IRenderer.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>

namespace magerie {

namespace {

using Q = std::array<double, 4>;  // x, y, z, w
using V = std::array<double, 3>;

constexpr double kControlReach = 7.0;   // px from a control's line that picks it, at least
constexpr double kControlScale = 0.06;  // a size-1 control's radius, times the skeleton's height

Q QMul(const Q& a, const Q& b) {
    return {a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
            a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
            a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
            a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]};
}

Q QConj(const Q& q) { return {-q[0], -q[1], -q[2], q[3]}; }

V QRotate(const Q& q, const V& v) {
    const Q p = QMul(QMul(q, Q{v[0], v[1], v[2], 0}), QConj(q));
    return {p[0], p[1], p[2]};
}

// The turn of a column-major matrix's upper 3x3.
Q TurnOf(const double* m) {
    const double r00 = m[0], r10 = m[1], r20 = m[2], r01 = m[4], r11 = m[5], r21 = m[6], r02 = m[8], r12 = m[9], r22 = m[10];
    const double trace = r00 + r11 + r22;
    Q q;
    if (trace > 0) {
        const double s = std::sqrt(trace + 1) * 2;
        q = {(r21 - r12) / s, (r02 - r20) / s, (r10 - r01) / s, s / 4};
    } else if (r00 > r11 && r00 > r22) {
        const double s = std::sqrt(1 + r00 - r11 - r22) * 2;
        q = {s / 4, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s};
    } else if (r11 > r22) {
        const double s = std::sqrt(1 + r11 - r00 - r22) * 2;
        q = {(r01 + r10) / s, s / 4, (r12 + r21) / s, (r02 - r20) / s};
    } else {
        const double s = std::sqrt(1 + r22 - r00 - r11) * 2;
        q = {(r02 + r20) / s, (r12 + r21) / s, s / 4, (r10 - r01) / s};
    }
    const double n = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (double& c : q) c /= n;
    return q;
}

// Column `c` of a column-major matrix's upper 3x3, normalised.
V Column(const double* m, int c) {
    V v = {m[c * 4], m[c * 4 + 1], m[c * 4 + 2]};
    const double n = std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (n > 1e-12) for (double& x : v) x /= n;
    return v;
}

void PLine(IRenderer& renderer, float x0, float y0, float x1, float y1, float width, const Color& c, float ox, float oy) {
    const float dx = x1 - x0, dy = y1 - y0, len = std::sqrt(dx * dx + dy * dy);
    if (len < 1e-3f) return;
    const float nx = -dy / len * width * 0.5f, ny = dx / len * width * 0.5f;
    const float v[8] = {x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny};
    const uint32_t idx[6] = {0, 1, 2, 0, 2, 3};
    renderer.DrawTriangles(v, 4, idx, 6, c, ox, oy);
}

double SegmentDistance(double px, double py, const std::array<float, 2>& a, const std::array<float, 2>& b) {
    const double dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
    double t = len2 > 1e-9 ? ((px - a[0]) * dx + (py - a[1]) * dy) / len2 : 0;
    t = std::clamp(t, 0.0, 1.0);
    return std::hypot(px - (a[0] + dx * t), py - (a[1] + dy * t));
}

// A shape's lines in its own frame (x, y, z in units of its radius; y the
// bone's way), each a polyline.
std::vector<std::vector<V>> ShapeLines(mesh::controls::Shape shape) {
    using mesh::controls::Shape;
    std::vector<std::vector<V>> out;
    const auto ring = [&](int a, int b, double r, V at, int sides) {
        std::vector<V> line;
        for (int i = 0; i <= sides; ++i) {
            const double t = 6.283185307179586 * i / sides;
            V p = at;
            p[static_cast<size_t>(a)] += r * std::cos(t);
            p[static_cast<size_t>(b)] += r * std::sin(t);
            line.push_back(p);
        }
        out.push_back(std::move(line));
    };
    switch (shape) {
        case Shape::Circle: ring(0, 2, 1, {0, 0, 0}, 32); break;
        case Shape::Square: out.push_back({{-1, 0, -1}, {1, 0, -1}, {1, 0, 1}, {-1, 0, 1}, {-1, 0, -1}}); break;
        case Shape::Cube: {
            const double h = 0.8;
            out.push_back({{-h, -h, -h}, {h, -h, -h}, {h, -h, h}, {-h, -h, h}, {-h, -h, -h}});
            out.push_back({{-h, h, -h}, {h, h, -h}, {h, h, h}, {-h, h, h}, {-h, h, -h}});
            for (double x : {-h, h})
                for (double z : {-h, h}) out.push_back({{x, -h, z}, {x, h, z}});
            break;
        }
        case Shape::Sphere:
            ring(0, 2, 1, {0, 0, 0}, 32);
            ring(0, 1, 1, {0, 0, 0}, 32);
            ring(1, 2, 1, {0, 0, 0}, 32);
            break;
        case Shape::Pin:
            out.push_back({{0, 0, 0}, {0, 1.6, 0}});
            ring(0, 1, 0.35, {0, 1.95, 0}, 20);
            break;
        case Shape::Arrows4:
            for (int k : {0, 2})
                for (double s : {-1.0, 1.0}) {
                    V tip = {0, 0, 0}, l = {0, 0, 0}, r = {0, 0, 0};
                    tip[static_cast<size_t>(k)] = s;
                    l[static_cast<size_t>(k)] = r[static_cast<size_t>(k)] = s * 0.72;
                    l[static_cast<size_t>(2 - k)] = 0.18;
                    r[static_cast<size_t>(2 - k)] = -0.18;
                    out.push_back({{0, 0, 0}, tip});
                    out.push_back({l, tip, r});
                }
            ring(0, 2, 0.4, {0, 0, 0}, 24);
            break;
        case Shape::Arrow: out.push_back({{0, 0, -1}, {0, 0, 1}, {0.3, 0, 0.6}, {-0.3, 0, 0.6}, {0, 0, 1}}); break;
        case Shape::Diamond: {
            const V ax[6] = {{1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}, {0, 0, 1}, {0, 0, -1}};
            for (int i = 0; i < 6; ++i)
                for (int j = i + 1; j < 6; ++j)
                    if (j != i + 1 || i % 2 != 0) out.push_back({ax[i], ax[j]});
            break;
        }
        case Shape::Gear:
            ring(0, 2, 0.8, {0, 0, 0}, 32);
            for (int i = 0; i < 8; ++i) {
                const double t = 6.283185307179586 * i / 8;
                out.push_back({{0.8 * std::cos(t), 0, 0.8 * std::sin(t)}, {1.05 * std::cos(t), 0, 1.05 * std::sin(t)}});
            }
            break;
    }
    return out;
}

// A control's entry put into sorted values, in place of one by its name.
void PutValue(std::vector<mesh::ControlValue>& values, const mesh::ControlValue& v) {
    auto at = std::lower_bound(values.begin(), values.end(), v.control, [](const mesh::ControlValue& x, const std::string& n) { return x.control < n; });
    if (at != values.end() && at->control == v.control) *at = v;
    else values.insert(at, v);
}

bool SameValue(const mesh::ControlValue* a, const mesh::ControlValue* b) {
    if (!a || !b) return a == b;
    for (int k = 0; k < 4; ++k) if (a->turn[k] != b->turn[k]) return false;
    for (int k = 0; k < 3; ++k) if (a->move[k] != b->move[k]) return false;
    return true;
}

} // namespace

void MeshViewElement::SetPosing(bool on) {
    if (_posing == on) return;
    if (_drag == Drag::Gizmo || _drag == Drag::JointPress) CancelDrag();
    if (_poseDragging) CancelPoseDrag();
    // The pick goes with the view, with no step of its own.
    SetControlSel("", false);
    if (mesh::MeshEngine* e = JointEngine()) e->SyncControl("");
    SetPainted(_posing, on);
    _jointHover = -1;
    _controlHover = -1;
    _hotHandle = mesh::GizmoHandle::None;
    _overlayDirty = true;
    Repaint();
}

void MeshViewElement::SetControlDefaults(const std::string& json) {
    if (!SetPainted(_controlDefaults, json)) return;
    _controlsFor = nullptr;
    Repaint();
}

void MeshViewElement::SetHiddenGroups(std::vector<std::string> groups) {
    if (!SetPainted(_hiddenGroups, std::move(groups))) return;
    _jointHover = -1;
    _controlHover = -1;
    Repaint();
}

void MeshViewElement::PickControl(const std::string& name) {
    SetControlSel(name.empty() || mesh::controls::Find(ShownControls(), name) ? name : std::string());
}

void MeshViewElement::SetControlSel(const std::string& name, bool commit) {
    if (name == _controlSel) return;
    _controlSel = name;
    mesh::MeshEngine* e = JointEngine();
    if (e) e->SetControl(name);
    // A control picked lets the joints go, in the same step.
    if (!name.empty() && !_jointSel.empty()) SetJointSel({}, false);
    if (e && commit) e->CommitSelection();
    _overlayDirty = true;
    Emit("{\"type\":\"control\",\"name\":" + json::Quote(name) + "}");
    Repaint();
}

std::string MeshViewElement::WithControlDefaults(std::string op) const {
    if (_controlDefaults.empty() || op.empty() || op.back() != '}') return op;
    op.pop_back();
    return op + ",\"controls\":" + _controlDefaults + "}";
}

std::vector<double> MeshViewElement::PosingWorld() const {
    std::vector<double> world;
    const mesh::MeshEngine* e = SkeletonEngine();
    const auto& rig = e ? e->Data().SharedRig() : nullptr;
    if (!rig || rig->joints.empty()) return world;
    if (_poseDragging && _poseDragWorld.size() == rig->joints.size() * 16) return _poseDragWorld;
    if (!OpenClip())
        if (const mesh::anim::LivePose* shown = mesh::anim::ShowPose(_skeletonNode, rig)) return shown->world;
    mesh::anim::PoseWorld(*rig, ShownControls(), EditedPose(), EditedValues(), world);
    return world;
}

std::vector<std::array<double, 3>> MeshViewElement::PosedPlaces() const {
    const std::vector<double> world = PosingWorld();
    std::vector<std::array<double, 3>> out(world.size() / 16);
    for (size_t j = 0; j < out.size(); ++j) out[j] = {world[j * 16 + 12], world[j * 16 + 13], world[j * 16 + 14]};
    return out;
}

const std::vector<mesh::controls::Control>& MeshViewElement::ShownControls() const {
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) {
        _controls.clear();
        _controlsFor = nullptr;
        return _controls;
    }
    if (rig != _controlsFor || _controlsDefaultsFor != _controlDefaults) {
        json::Value defaults;
        const bool any = !_controlDefaults.empty() && json::Parse(_controlDefaults, defaults);
        _controls = mesh::controls::Resolve(*rig, any ? &defaults : nullptr);
        _controlsFor = rig;
        _controlsDefaultsFor = _controlDefaults;
    }
    return _controls;
}

const std::vector<mesh::ControlValue>& MeshViewElement::ShownValues() const {
    static const std::vector<mesh::ControlValue> none;
    if (_poseDragging) return _valuesDrag;
    return SkeletonRig() ? EditedValues() : none;
}

const mesh::KeyedClip* MeshViewElement::EditedClip() const {
    const mesh::Rig* rig = SkeletonRig();
    return rig && !_editClip.empty() && !LayerTarget() ? rig->FindKeyed(_editClip) : nullptr;
}

const mesh::Clip* MeshViewElement::OpenClip() const {
    const mesh::Rig* rig = SkeletonRig();
    return rig && !_editClip.empty() ? rig->FindClip(_editClip) : nullptr;
}

bool MeshViewElement::HasEditLayer() const {
    const mesh::Clip* clip = _editLayer.empty() ? nullptr : OpenClip();
    if (!clip || !clip->edit) return false;
    for (const mesh::EditLayer& l : clip->edit->layers) if (l.name == _editLayer) return true;
    return false;
}

bool MeshViewElement::LayerTarget() const {
    if (_editLayer.empty() || !OpenClip()) return false;
    // One of the clip's layers, or on a clip the editor does not key one
    // the first key makes.
    return HasEditLayer() || !SkeletonRig()->FindKeyed(_editClip);
}

bool MeshViewElement::ShownFromTracks() const {
    return OpenClip() && !EditedClip();
}

bool MeshViewElement::Keyable() const {
    return !ShownFromTracks() || LayerTarget();
}

const std::vector<mesh::JointPose>& MeshViewElement::EditedPose() const {
    static const std::vector<mesh::JointPose> none;
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) return none;
    const mesh::KeyedClip* clip = EditedClip();
    const mesh::Clip* played = clip ? nullptr : OpenClip();
    if (!clip && !played) return rig->pose;
    if (_editFor != rig || _editClipFor != _editClip || _editFrameFor != _editFrame || _editLayerFor != _editLayer) {
        if (clip) {
            mesh::anim::KeyedPoseAt(*clip, _editFrame, _editPose, _editValues);
        } else {
            // The clip as it plays there (its edit's bake), every joint's
            // turn and its place over the rest, with every limb in FK: the
            // pose a drag starts from, and what the layer's key is worked
            // out against.
            std::vector<double> places, turns, rest, restTurns;
            mesh::SampleLocal(*rig, played, _editFrame / std::max(1e-6, static_cast<double>(played->fps)), places, turns, true);
            mesh::SampleLocal(*rig, nullptr, 0, rest, restTurns);
            _editPose.clear();
            for (size_t j = 0; j < rig->joints.size(); ++j) {
                mesh::JointPose p;
                p.joint = rig->joints[j].id;
                for (size_t k = 0; k < 4; ++k) p.turn[k] = static_cast<float>(turns[j * 4 + k]);
                for (size_t k = 0; k < 3; ++k) p.move[k] = static_cast<float>(places[j * 3 + k] - rest[j * 3 + k]);
                _editPose.push_back(p);
            }
            _editValues.clear();
            for (const mesh::controls::Control& c : ShownControls()) {
                if (c.kind != mesh::controls::Kind::Ik) continue;
                mesh::ControlValue v;
                v.control = c.name;
                v.ik = 0;
                _editValues.push_back(v);
            }
            std::sort(_editValues.begin(), _editValues.end(), [](const mesh::ControlValue& a, const mesh::ControlValue& b) { return a.control < b.control; });
        }
        _editFor = rig;
        _editClipFor = _editClip;
        _editFrameFor = _editFrame;
        _editLayerFor = _editLayer;
    }
    return _editPose;
}

const std::vector<mesh::ControlValue>& MeshViewElement::EditedValues() const {
    static const std::vector<mesh::ControlValue> none;
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) return none;
    if (!OpenClip()) return rig->controlPose;
    EditedPose();
    return _editValues;
}

std::string MeshViewElement::PoseOrKeyOp(const std::string& setJson) const {
    if (LayerTarget()) return LayerKeyOp(setJson);
    if (!EditedClip()) return WithControlDefaults("{\"op\":\"pose\",\"set\":" + setJson + "}");
    char at[48];
    std::snprintf(at, sizeof at, ",\"at\":%.9g", _editFrame);
    return WithControlDefaults("{\"op\":\"key\",\"clip\":" + json::Quote(_editClip) + at + ",\"set\":" + setJson + "}");
}

// A drag's set over a layer: the joints it moves, each one's turn and
// place from its parent as solved, keyed through the layer at the frame
// (the layerKey op's pose entries); "" when nothing moves.
std::string MeshViewElement::LayerKeyOp(const std::string& setJson) const {
    const mesh::Rig* rig = SkeletonRig();
    json::Value set;
    if (!rig || !json::Parse(setJson, set) || !set.IsArray()) return std::string();
    const auto& list = ShownControls();
    std::vector<mesh::JointPose> pose = EditedPose();
    std::vector<mesh::ControlValue> values = EditedValues();
    std::vector<double> places0, turns0, places, turns;
    mesh::anim::PosedLocal(*rig, list, pose, values, places0, turns0);
    mesh::anim::SetNamed named;
    std::string error;
    if (!mesh::anim::ApplySet(*rig, list, set, "layerKey", pose, values, named, error)) return std::string();
    mesh::anim::PosedLocal(*rig, list, pose, values, places, turns);
    std::string entries;
    for (size_t j = 0; j < rig->joints.size(); ++j) {
        double dq = 0, dp = 0;
        for (size_t k = 0; k < 4; ++k) dq = std::max(dq, std::fabs(turns[j * 4 + k] - turns0[j * 4 + k]));
        for (size_t k = 0; k < 3; ++k) dp = std::max(dp, std::fabs(places[j * 3 + k] - places0[j * 3 + k]));
        if (dq < 1e-7 && dp < 1e-9) continue;
        char e[320];
        int n = std::snprintf(e, sizeof e, "{\"joint\":%u,\"turn\":[%.9g,%.9g,%.9g,%.9g]", rig->joints[j].id, turns[j * 4], turns[j * 4 + 1], turns[j * 4 + 2], turns[j * 4 + 3]);
        if (dp >= 1e-9) n += std::snprintf(e + n, sizeof e - static_cast<size_t>(n), ",\"move\":[%.9g,%.9g,%.9g]", places[j * 3], places[j * 3 + 1], places[j * 3 + 2]);
        std::snprintf(e + n, sizeof e - static_cast<size_t>(n), "}");
        entries += (entries.empty() ? "" : ",") + std::string(e);
    }
    if (entries.empty()) return std::string();
    char at[48];
    std::snprintf(at, sizeof at, ",\"at\":%.9g", _editFrame);
    const char* adds = HasEditLayer() ? "" : ",\"addLayer\":true";
    return "{\"op\":\"layerKey\",\"clip\":" + json::Quote(_editClip) + ",\"layer\":" + json::Quote(_editLayer) + adds + at + ",\"pose\":[" + entries + "]}";
}

void MeshViewElement::SetEditClip(const std::string& clip, double frame, const std::string& layer) {
    if (!std::isfinite(frame) || frame < 0) frame = 0;
    if (clip == _editClip && frame == _editFrame && layer == _editLayer) return;
    // A drag under way ends where it was: the frame or clip under it moved.
    if (_poseDragging) CancelPoseDrag();
    const bool closed = !_editClip.empty() && clip.empty();
    _editClip = clip;
    _editFrame = frame;
    _editLayer = clip.empty() ? std::string() : layer;
    if (closed && !_skeletonNode.empty()) mesh::anim::ClearLivePose(_skeletonNode);
    _editLiveRig = nullptr;
    _editLiveFrame = -1;
    ++_poseDragTick;
    Repaint();
}

bool MeshViewElement::ControlHidden(const mesh::controls::Control& c) const {
    return std::find(_hiddenGroups.begin(), _hiddenGroups.end(), c.group) != _hiddenGroups.end();
}

// Shown: its group is, and a limb shows its IK square and pole in IK, its
// joints' circles in FK.
bool MeshViewElement::ControlShown(const mesh::controls::Control& c, const std::vector<mesh::ControlValue>& values) const {
    using mesh::controls::Kind;
    if (ControlHidden(c) || c.drives.empty()) return false;
    switch (c.kind) {
        case Kind::Ik: return mesh::anim::InIk(c, values);
        case Kind::Pole:
            for (const mesh::controls::Control& ik : ShownControls())
                if (ik.kind == Kind::Ik && ik.pole == c.name) return !ControlHidden(ik) && mesh::anim::InIk(ik, values);
            return false;
        case Kind::Curl: return true;
        case Kind::Fk: return LimbOfJoint(c.drives[0], values) < 0;
    }
    return true;
}

int32_t MeshViewElement::LimbOfJoint(uint32_t joint, const std::vector<mesh::ControlValue>& values) const {
    const auto& list = ShownControls();
    for (size_t i = 0; i < list.size(); ++i) {
        const mesh::controls::Control& c = list[i];
        if (c.kind != mesh::controls::Kind::Ik || !mesh::anim::InIk(c, values)) continue;
        if (std::find(c.drives.begin(), c.drives.end(), joint) != c.drives.end()) return static_cast<int32_t>(i);
    }
    return -1;
}

const mesh::controls::Control* MeshViewElement::PickedControlOf() const {
    if (_controlSel.empty()) return nullptr;
    const mesh::controls::Control* c = mesh::controls::Find(ShownControls(), _controlSel);
    return c && ControlShown(*c, ShownValues()) ? c : nullptr;
}

bool MeshViewElement::ControlMatrix(const mesh::controls::Control& c, double out[16]) const {
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) return false;
    std::vector<double> places, turns;
    mesh::anim::HeldLocal(*rig, _poseDragging ? _poseDrag : EditedPose(), places, turns);
    return mesh::anim::ControlWorld(*rig, ShownControls(), c, ShownValues(), places, turns, out);
}

int32_t MeshViewElement::ControlOfJoint(int32_t joint) const {
    const mesh::Rig* rig = SkeletonRig();
    if (!rig || joint < 0 || static_cast<size_t>(joint) >= rig->joints.size()) return -1;
    const uint32_t id = rig->joints[static_cast<size_t>(joint)].id;
    const auto& list = ShownControls();
    const auto& values = ShownValues();
    for (size_t i = 0; i < list.size(); ++i) {
        if (list[i].kind != mesh::controls::Kind::Fk || !ControlShown(list[i], values)) continue;
        if (std::find(list[i].drives.begin(), list[i].drives.end(), id) != list[i].drives.end()) return static_cast<int32_t>(i);
    }
    return -1;
}

std::vector<MeshViewElement::ControlCurve> MeshViewElement::ControlCurves() const {
    using mesh::controls::Kind;
    std::vector<ControlCurve> out;
    const mesh::Rig* rig = SkeletonRig();
    if (!rig || rig->joints.empty()) return out;
    const std::vector<double> world = PosingWorld();
    if (world.size() != rig->joints.size() * 16) return out;
    double lo = 1e300, hi = -1e300;
    for (const mesh::Joint& j : rig->joints) {
        lo = std::min(lo, static_cast<double>(j.at[1]));
        hi = std::max(hi, static_cast<double>(j.at[1]));
    }
    const double unit = std::max(hi - lo, 0.05) * kControlScale;
    const mesh::PickView v = View();
    const auto& list = ShownControls();
    const auto& values = ShownValues();
    // The pose as shown, for where the squares and poles are.
    std::vector<double> places, turns;
    mesh::anim::HeldLocal(*rig, _poseDragging ? _poseDrag : EditedPose(), places, turns);
    for (size_t ci = 0; ci < list.size(); ++ci) {
        const mesh::controls::Control& c = list[ci];
        if (!ControlShown(c, values)) continue;
        // An IK square or a pole ball grows by the square root of the user's
        // Overlay Scale (bold lines without one square over its twin); an FK
        // ring keeps fitting its limb.
        double r = unit * c.size * (c.kind == Kind::Ik || c.kind == Kind::Pole ? std::sqrt(_overlayMul) : 1.0);
        if (c.kind == Kind::Ik && r > unit * c.size) {
            // A square never grows into another limb's: at most half the
            // way to the nearest other IK end, measured at rest so it does
            // not change as a foot moves.
            const int32_t end = rig->IndexOfJoint(c.drives[2]);
            double gap = 1e300;
            for (const mesh::controls::Control& o : list) {
                if (o.kind != Kind::Ik || &o == &c) continue;
                const int32_t other = rig->IndexOfJoint(o.drives[2]);
                if (end < 0 || other < 0) continue;
                const float* a = rig->joints[static_cast<size_t>(end)].at;
                const float* b = rig->joints[static_cast<size_t>(other)].at;
                gap = std::min(gap, std::sqrt(static_cast<double>(a[0] - b[0]) * (a[0] - b[0]) + static_cast<double>(a[1] - b[1]) * (a[1] - b[1]) + static_cast<double>(a[2] - b[2]) * (a[2] - b[2])));
            }
            r = std::max(unit * c.size, std::min(r, gap * 0.48));
        }
        int32_t j = rig->IndexOfJoint(c.drives[0]);
        if (j < 0) continue;
        V at;
        V axes[3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
        ControlCurve curve;
        if (c.kind == Kind::Ik || c.kind == Kind::Pole) {
            double m[16];
            if (!mesh::anim::ControlWorld(*rig, list, c, values, places, turns, m)) continue;
            at = {m[12], m[13], m[14]};
            for (int k = 0; k < 3; ++k) axes[k] = Column(m, k);
            j = rig->IndexOfJoint(c.drives[c.kind == Kind::Ik ? 2 : 1]);
            if (j < 0) continue;
            if (c.kind == Kind::Pole) {
                // The pole's line from the limb's middle joint.
                const double* mid = &world[static_cast<size_t>(j) * 16 + 12];
                double x0, y0, x1, y1, d;
                if (mesh::Project(_camera, v.Aspect(), v.width, v.height, mid, x0, y0, d) && mesh::Project(_camera, v.Aspect(), v.width, v.height, at.data(), x1, y1, d))
                    curve.guide = {{static_cast<float>(x0), static_cast<float>(y0)}, {static_cast<float>(x1), static_cast<float>(y1)}};
            }
        } else {
            const double* m = &world[static_cast<size_t>(j) * 16];
            at = {m[12], m[13], m[14]};
            if (!c.worldFrame || c.kind == Kind::Curl) {
                const float* o = rig->joints[static_cast<size_t>(j)].orient;
                const Q turn = QMul(TurnOf(m), Q{o[0], o[1], o[2], o[3]});
                for (int k = 0; k < 3; ++k) {
                    V e = {0, 0, 0};
                    e[static_cast<size_t>(k)] = 1;
                    axes[k] = QRotate(turn, e);
                }
            }
            // A hand's gear out past its fingers, clear of the wrist's circle.
            if (c.kind == Kind::Curl)
                for (int k = 0; k < 3; ++k) at[static_cast<size_t>(k)] += axes[1][static_cast<size_t>(k)] * r * 3;
        }
        curve.control = ci;
        curve.joint = j;
        double cx = 0, cy = 0, depth = 0;
        if (!mesh::Project(_camera, v.Aspect(), v.width, v.height, at.data(), cx, cy, depth)) continue;
        curve.centre = {static_cast<float>(cx), static_cast<float>(cy)};
        double far = -1;
        bool whole = true;
        for (const std::vector<V>& line : ShapeLines(c.shape)) {
            std::vector<std::array<float, 2>> screen;
            for (const V& p : line) {
                double w[3];
                for (int k = 0; k < 3; ++k) w[k] = at[static_cast<size_t>(k)] + r * (p[0] * axes[0][static_cast<size_t>(k)] + p[1] * axes[1][static_cast<size_t>(k)] + p[2] * axes[2][static_cast<size_t>(k)]);
                double sx, sy, d;
                if (!mesh::Project(_camera, v.Aspect(), v.width, v.height, w, sx, sy, d)) {
                    whole = false;
                    break;
                }
                screen.push_back({static_cast<float>(sx), static_cast<float>(sy)});
                const double away = std::hypot(sx - cx, sy - cy);
                if (away > far) {
                    far = away;
                    curve.tip = {static_cast<float>(sx), static_cast<float>(sy)};
                }
            }
            if (!whole) break;
            curve.lines.push_back(std::move(screen));
        }
        if (whole && !curve.lines.empty()) out.push_back(std::move(curve));
    }
    return out;
}

// A control's grab area: 7 px either side of its line, more under a line
// zoomed in past that.
double MeshViewElement::ControlReach() const {
    return std::max(kControlReach, OverlayWidth(2.5f, OverlayScale()) * 0.5 + 4.0);
}

int32_t MeshViewElement::ControlIndexAt(double lx, double ly) const {
    int32_t best = -1;
    double bestD = ControlReach();
    for (const ControlCurve& c : ControlCurves()) {
        for (const auto& line : c.lines) {
            for (size_t i = 1; i < line.size(); ++i) {
                const double d = SegmentDistance(lx, ly, line[i - 1], line[i]);
                if (d < bestD) {
                    bestD = d;
                    best = static_cast<int32_t>(c.control);
                }
            }
        }
    }
    return best;
}

int32_t MeshViewElement::ControlAt(double lx, double ly) const {
    const int32_t ci = ControlIndexAt(lx, ly);
    const mesh::Rig* rig = SkeletonRig();
    if (ci < 0 || !rig) return -1;
    const mesh::controls::Control& c = ShownControls()[static_cast<size_t>(ci)];
    return c.kind == mesh::controls::Kind::Fk ? rig->IndexOfJoint(c.drives[0]) : -1;
}

int32_t MeshViewElement::GlassJointAt(double lx, double ly) const {
    const mesh::MeshData* body = Mesh();
    const mesh::Rig* rig = SkeletonRig();
    if (!body || !rig || !body->HasWeights() || !body->GetRig() || body->Faces().empty()) return -1;
    const mesh::PickView v = View();
    double o[3], d[3], t = 0;
    mesh::RayAt(_camera, v.Aspect(), v.width, v.height, lx, ly, o, d);
    const int32_t face = mesh::RayFace(*body, o, d, t);
    if (face == mesh::kNone) return -1;
    // The face's vertices' weights, summed by the body's joint.
    const mesh::Rig& own = *body->GetRig();
    std::vector<double> carried(own.joints.size(), 0);
    for (int32_t vi : body->FaceVertices(face)) {
        const mesh::VertexWeights& w = body->Weights()[static_cast<size_t>(vi)];
        for (int k = 0; k < 4; ++k)
            if (w.weight[k] > 0 && w.joint[k] < carried.size()) carried[w.joint[k]] += w.weight[k];
    }
    const auto heaviest = std::max_element(carried.begin(), carried.end());
    if (heaviest == carried.end() || *heaviest <= 0) return -1;
    return rig->JointIndex(own.joints[static_cast<size_t>(heaviest - carried.begin())].name);
}

bool MeshViewElement::PosePointerDown(double lx, double ly, uint32_t modifiers) {
    const mesh::Rig* rig = SkeletonRig();
    const int32_t ci = ControlIndexAt(lx, ly);
    _jointPress = 0;
    _controlPress.clear();
    _curlDragging = false;
    _jointDownModifiers = modifiers;
    _jointDragging = false;
    for (double& c : _jointMove) c = 0;
    if (ci >= 0 && rig) {
        const mesh::controls::Control& c = ShownControls()[static_cast<size_t>(ci)];
        if (c.kind == mesh::controls::Kind::Fk) _jointPress = c.drives[0];
        else _controlPress = c.name;
    }
    _drag = _jointPress || !_controlPress.empty() ? Drag::JointPress : Drag::JointEmpty;
    return true;
}

// A hand's gear dragged across: its curl from where the drag began, a
// full curl over this many points, right closing the fingers (as the card's
// Curl slider runs).
constexpr double kCurlDragPoints = 160.0;

std::string MeshViewElement::CurlDragEntry(double lx) const {
    const double curl = std::clamp(_curlFrom + (lx - _downX) / kCurlDragPoints, 0.0, 1.0);
    return "{\"control\":" + json::Quote(_controlPress) + ",\"curl\":" + json::Stringify(json::Value::MakeNumber(curl)) + "}";
}

// A press on a square or a pole that moves: picked, and dragged in the view's
// plane from where it was pressed. A press on a hand's gear: picked, and a
// drag across curls the fingers.
void MeshViewElement::PosePointerMove(double lx, double ly) {
    if (_drag != Drag::JointPress || _controlPress.empty()) return;
    if (_curlDragging) {
        PoseControl(CurlDragEntry(lx), false);
        return;
    }
    if (std::hypot(lx - _downX, ly - _downY) < 3.0) return;
    const mesh::controls::Control* c = mesh::controls::Find(ShownControls(), _controlPress);
    if (c && c->kind == mesh::controls::Kind::Curl) {
        SetControlSel(_controlPress);
        const mesh::ControlValue* v = mesh::anim::ValueOf(EditedValues(), c->name);
        _curlFrom = v ? v->curl : 0.0f;
        _curlDragging = true;
        PoseControl(CurlDragEntry(lx), false);
        return;
    }
    if (!c || (c->kind != mesh::controls::Kind::Ik && c->kind != mesh::controls::Kind::Pole)) return;
    SetControlSel(_controlPress);
    _controlPress.clear();
    if (BeginPoseDrag(mesh::GizmoHandle::View, _downX, _downY, mesh::GizmoTool::Move)) UpdateGizmo(lx, ly);
    else _drag = Drag::None;
}

void MeshViewElement::PosePointerUp(Drag drag, double lx, double ly) {
    const bool shift = (_jointDownModifiers & Modifier::Shift) != 0;
    const mesh::Rig* rig = SkeletonRig();
    if (drag == Drag::JointPress && _curlDragging) {
        // The gear's drag lands: one pose or key step (the pick was its own).
        PoseControl(CurlDragEntry(lx), true);
        _curlDragging = false;
        _controlPress.clear();
        return;
    }
    if (drag == Drag::JointPress && !_controlPress.empty()) {
        SetControlSel(_controlPress);
    } else if (drag == Drag::JointPress && _jointPress) {
        // A click on a joint's circle: it alone, or Shift toggles it.
        std::vector<uint32_t> next = _controlSel.empty() ? _jointSel : std::vector<uint32_t>();
        const auto found = std::find(next.begin(), next.end(), _jointPress);
        if (!shift) next = {_jointPress};
        else if (found != next.end()) next.erase(found);
        else next.push_back(_jointPress);
        SetControlSel("", false);
        if (next != _jointSel) SetJointSel(std::move(next));
    } else if (drag == Drag::JointEmpty && rig) {
        // A click on the body: the limb's square when the joint carrying it
        // is in an IK limb, else that joint (the nearest up from it with a
        // circle shown: a twist joint's parent, a hidden finger's hand).
        int32_t j = GlassJointAt(lx, ly);
        const int32_t limb = j >= 0 ? LimbOfJoint(rig->joints[static_cast<size_t>(j)].id, ShownValues()) : -1;
        if (limb >= 0) {
            SetControlSel(ShownControls()[static_cast<size_t>(limb)].name);
        } else {
            while (j >= 0 && ControlOfJoint(j) < 0) j = rig->joints[static_cast<size_t>(j)].parent;
            if (j >= 0) {
                SetControlSel("", false);
                SetJointSel({rig->joints[static_cast<size_t>(j)].id});
            } else if (!shift) {
                SetControlSel("", false);
                if (!_jointSel.empty()) SetJointSel({});
            }
        }
    }
    // A pick that changed only the control is its step here (a no-op when
    // SetJointSel made it).
    if (mesh::MeshEngine* e = JointEngine()) e->CommitSelection();
    _controlPress.clear();
}

bool MeshViewElement::PosePivot(double out[3]) const {
    return PosePivotFor(_tool, out);
}

bool MeshViewElement::PosePivotFor(mesh::GizmoTool tool, double out[3]) const {
    using mesh::controls::Kind;
    // A clip only shown keys nothing: no gizmo to grab.
    if (!_posing || !Keyable() || (tool != mesh::GizmoTool::Rotate && tool != mesh::GizmoTool::Move)) return false;
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) return false;
    if (const mesh::controls::Control* c = PickedControlOf()) {
        // A square moves and turns, a pole moves; a gear has its sliders.
        if (c->kind == Kind::Curl || (c->kind == Kind::Pole && tool == mesh::GizmoTool::Rotate)) return false;
        double m[16];
        if (!ControlMatrix(*c, m)) return false;
        for (int k = 0; k < 3; ++k) out[k] = m[12 + k];
        return true;
    }
    if (_jointSel.empty()) return false;
    const int32_t j = rig->IndexOfJoint(_jointSel.back());
    const int32_t c = ControlOfJoint(j);
    if (c < 0) return false;
    if (tool == mesh::GizmoTool::Move && !ShownControls()[static_cast<size_t>(c)].move) return false;
    const std::vector<double> world = PosingWorld();
    if (world.size() < static_cast<size_t>(j + 1) * 16) return false;
    for (int k = 0; k < 3; ++k) out[k] = world[static_cast<size_t>(j) * 16 + 12 + static_cast<size_t>(k)];
    return true;
}

mesh::GizmoFrame MeshViewElement::PoseGizmoFrame() const {
    if (_tool != mesh::GizmoTool::Rotate) return mesh::GizmoFrame();
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) return mesh::GizmoFrame();
    double rows[3][3];
    if (const mesh::controls::Control* c = PickedControlOf()) {
        // A square turns in its own frame.
        double m[16];
        if (c->kind != mesh::controls::Kind::Ik || !ControlMatrix(*c, m)) return mesh::GizmoFrame();
        for (int k = 0; k < 3; ++k) {
            const V a = Column(m, k);
            for (int i = 0; i < 3; ++i) rows[k][i] = a[static_cast<size_t>(i)];
        }
        return mesh::GizmoFrame::Of(rows);
    }
    if (_jointSel.empty()) return mesh::GizmoFrame();
    const int32_t j = rig->IndexOfJoint(_jointSel.back());
    const int32_t c = ControlOfJoint(j);
    if (c < 0 || ShownControls()[static_cast<size_t>(c)].worldFrame) return mesh::GizmoFrame();
    const std::vector<double> world = PosingWorld();
    if (world.size() < static_cast<size_t>(j + 1) * 16) return mesh::GizmoFrame();
    const float* o = rig->joints[static_cast<size_t>(j)].orient;
    const Q turn = QMul(TurnOf(&world[static_cast<size_t>(j) * 16]), Q{o[0], o[1], o[2], o[3]});
    for (int k = 0; k < 3; ++k) {
        V e = {0, 0, 0};
        e[static_cast<size_t>(k)] = 1;
        const V a = QRotate(turn, e);
        for (int i = 0; i < 3; ++i) rows[k][i] = a[static_cast<size_t>(i)];
    }
    mesh::GizmoFrame frame = mesh::GizmoFrame::Of(rows);
    // A hinge turns about its axis alone: that ring only.
    const mesh::JointMotion& motion = rig->joints[static_cast<size_t>(j)].motion;
    if (motion.kind == mesh::MotionKind::Hinge && motion.axis < 3) frame.only = static_cast<int8_t>(motion.axis);
    return frame;
}

bool MeshViewElement::BeginPoseDrag(mesh::GizmoHandle handle, double lx, double ly, mesh::GizmoTool tool) {
    double pivot[3];
    const mesh::MeshEngine* e = SkeletonEngine();
    if (!e || !e->Data().GetRig() || !PosePivotFor(tool, pivot)) return false;
    if (!mesh::BeginGizmoDrag(_gizmo, tool, handle, View(), pivot, lx, ly, FrameNow())) return false;
    const mesh::controls::Control* picked = PickedControlOf();
    _poseDragControl = picked ? picked->name : std::string();
    _poseStart = EditedPose();
    _poseDrag = _poseStart;
    _valuesStart = EditedValues();
    _valuesDrag = _valuesStart;
    _poseDragWorld = PosingWorld();
    _poseDragging = true;
    for (int i = 0; i < 16; ++i) _matrix[i] = (i % 5 == 0) ? 1.0 : 0.0;
    _hotHandle = handle;
    _drag = Drag::Gizmo;
    Repaint();
    return true;
}

// The drag (_matrix) put on the picked joint, from the pose it began on.
// Rotate: its world turn W = P k (P its parent's world turn) becomes G W, so
// its key becomes P^-1 G P k. Move: the drag's offset in its parent's frame,
// added to its move. The limbs in IK solve under it (a body lowered keeps
// its feet planted).
void MeshViewElement::ApplyPoseDrag() {
    if (!_poseDragControl.empty()) {
        ApplyControlDrag();
        return;
    }
    const mesh::MeshEngine* e = SkeletonEngine();
    const auto& rig = e ? e->Data().SharedRig() : nullptr;
    if (!rig || _jointSel.empty()) return;
    const int32_t j = rig->IndexOfJoint(_jointSel.back());
    if (j < 0) return;
    std::vector<double> places, turns;
    mesh::anim::PoseLocal(*rig, _poseStart, places, turns);
    const Q key = {turns[static_cast<size_t>(j) * 4], turns[static_cast<size_t>(j) * 4 + 1], turns[static_cast<size_t>(j) * 4 + 2], turns[static_cast<size_t>(j) * 4 + 3]};
    // The parent's world turn as shown: held, solved, its twist included.
    std::vector<double> shownPlaces, twisted;
    mesh::anim::PosedLocal(*rig, ShownControls(), _poseStart, _valuesStart, shownPlaces, twisted);
    mesh::ApplyTwists(*rig, twisted);
    Q parent = {0, 0, 0, 1};
    std::vector<int32_t> chain;
    for (int32_t p = rig->joints[static_cast<size_t>(j)].parent; p >= 0; p = rig->joints[static_cast<size_t>(p)].parent) chain.push_back(p);
    for (auto it = chain.rbegin(); it != chain.rend(); ++it) {
        const size_t p = static_cast<size_t>(*it);
        parent = QMul(parent, Q{twisted[p * 4], twisted[p * 4 + 1], twisted[p * 4 + 2], twisted[p * 4 + 3]});
    }
    mesh::JointPose next;
    next.joint = rig->joints[static_cast<size_t>(j)].id;
    const auto was = std::find_if(_poseStart.begin(), _poseStart.end(), [&](const mesh::JointPose& p) { return p.joint == next.joint; });
    if (was != _poseStart.end()) next = *was;
    if (_gizmo.tool == mesh::GizmoTool::Move) {
        const V by = QRotate(QConj(parent), V{_matrix[12], _matrix[13], _matrix[14]});
        for (int k = 0; k < 3; ++k) next.move[k] = static_cast<float>(next.move[k] + by[static_cast<size_t>(k)]);
    } else {
        Q turned = QMul(QMul(QMul(QConj(parent), TurnOf(_matrix)), parent), key);
        const double n = std::sqrt(turned[0] * turned[0] + turned[1] * turned[1] + turned[2] * turned[2] + turned[3] * turned[3]);
        const double sign = turned[3] < 0 ? -1.0 : 1.0;
        for (int k = 0; k < 4; ++k) next.turn[k] = static_cast<float>(turned[static_cast<size_t>(k)] * sign / n);
    }
    _poseDrag = _poseStart;
    auto at = std::lower_bound(_poseDrag.begin(), _poseDrag.end(), next.joint, [](const mesh::JointPose& p, uint32_t id) { return p.joint < id; });
    if (at != _poseDrag.end() && at->joint == next.joint) *at = next;
    else _poseDrag.insert(at, next);
    mesh::anim::PoseWorld(*rig, ShownControls(), _poseDrag, _valuesStart, _poseDragWorld);
    if (!_skeletonNode.empty()) mesh::anim::SetLivePose(_skeletonNode, rig, _poseDragWorld);
    ++_poseDragTick;
    Repaint();
}

// The drag put on the picked square or pole: its values are in the space
// of the skeleton's root (ControlSpace S), so a world move d adds S^-1 d to
// its move, and a turn G makes its turn S^-1 G S t.
void MeshViewElement::ApplyControlDrag() {
    const mesh::MeshEngine* e = SkeletonEngine();
    const auto& rig = e ? e->Data().SharedRig() : nullptr;
    if (!rig) return;
    const auto& list = ShownControls();
    const mesh::controls::Control* c = mesh::controls::Find(list, _poseDragControl);
    if (!c) return;
    std::vector<double> places, turns;
    mesh::anim::HeldLocal(*rig, _poseStart, places, turns);
    const mesh::anim::ControlSpace sp = mesh::anim::SpaceOf(*rig, *c, places, turns);
    const Q space = {sp.turn[0], sp.turn[1], sp.turn[2], sp.turn[3]};
    mesh::ControlValue v;
    v.control = c->name;
    if (const mesh::ControlValue* was = mesh::anim::ValueOf(_valuesStart, c->name)) v = *was;
    if (_gizmo.tool == mesh::GizmoTool::Move) {
        const V by = QRotate(QConj(space), V{_matrix[12], _matrix[13], _matrix[14]});
        for (int k = 0; k < 3; ++k) v.move[k] = static_cast<float>(v.move[k] + by[static_cast<size_t>(k)]);
    } else {
        Q turned = QMul(QMul(QMul(QConj(space), TurnOf(_matrix)), space), Q{v.turn[0], v.turn[1], v.turn[2], v.turn[3]});
        const double n = std::sqrt(turned[0] * turned[0] + turned[1] * turned[1] + turned[2] * turned[2] + turned[3] * turned[3]);
        const double sign = turned[3] < 0 ? -1.0 : 1.0;
        for (int k = 0; k < 4; ++k) v.turn[k] = static_cast<float>(turned[static_cast<size_t>(k)] * sign / n);
    }
    _valuesDrag = _valuesStart;
    PutValue(_valuesDrag, v);
    mesh::anim::PoseWorld(*rig, list, _poseStart, _valuesDrag, _poseDragWorld);
    if (!_skeletonNode.empty()) mesh::anim::SetLivePose(_skeletonNode, rig, _poseDragWorld);
    ++_poseDragTick;
    Repaint();
}

void MeshViewElement::CommitPoseDrag() {
    _poseDragging = false;
    const mesh::Rig* rig = SkeletonRig();
    if (!_poseDragControl.empty()) {
        const mesh::ControlValue* now = mesh::anim::ValueOf(_valuesDrag, _poseDragControl);
        if (now && !SameValue(mesh::anim::ValueOf(_valuesStart, _poseDragControl), now)) {
            char numbers[256];
            std::snprintf(numbers, sizeof numbers, ",\"move\":[%.9g,%.9g,%.9g],\"turn\":[%.9g,%.9g,%.9g,%.9g]}]", now->move[0], now->move[1], now->move[2], now->turn[0],
                          now->turn[1], now->turn[2], now->turn[3]);
            RunSkeletonOp(PoseOrKeyOp("[{\"control\":" + json::Quote(_poseDragControl) + numbers));
        }
    } else {
        const uint32_t id = _jointSel.empty() ? 0 : _jointSel.back();
        const auto find = [&](const std::vector<mesh::JointPose>& pose) -> const mesh::JointPose* {
            for (const mesh::JointPose& p : pose) if (p.joint == id) return &p;
            return nullptr;
        };
        const mesh::JointPose* was = find(_poseStart);
        const mesh::JointPose* now = find(_poseDrag);
        bool changed = (was == nullptr) != (now == nullptr);
        if (was && now) {
            for (int k = 0; k < 4; ++k) changed = changed || was->turn[k] != now->turn[k];
            for (int k = 0; k < 3; ++k) changed = changed || was->move[k] != now->move[k];
        }
        if (changed && now && rig && rig->IndexOfJoint(id) >= 0) {
            char op[256];
            std::snprintf(op, sizeof op, "[{\"joint\":%u,\"turn\":[%.9g,%.9g,%.9g,%.9g],\"move\":[%.9g,%.9g,%.9g]}]", id, now->turn[0],
                          now->turn[1], now->turn[2], now->turn[3], now->move[0], now->move[1], now->move[2]);
            RunSkeletonOp(PoseOrKeyOp(op));
        }
    }
    // The pose is kept now (or never moved): the live one goes.
    CancelPoseDrag();
}

void MeshViewElement::CancelPoseDrag() {
    _poseDragging = false;
    if (!_skeletonNode.empty()) mesh::anim::ClearLivePose(_skeletonNode);
    // An open clip's pose is set live again on the next tick.
    _editLiveRig = nullptr;
    _poseDragControl.clear();
    _poseStart.clear();
    _poseDrag.clear();
    _valuesStart.clear();
    _valuesDrag.clear();
    _poseDragWorld.clear();
    ++_poseDragTick;
    Repaint();
}

void MeshViewElement::PoseControl(const std::string& entryJson, bool commit) {
    const mesh::MeshEngine* e = SkeletonEngine();
    const auto& rig = e ? e->Data().SharedRig() : nullptr;
    json::Value entry;
    const mesh::controls::Control* c = nullptr;
    if (rig && _posing && !entryJson.empty() && json::Parse(entryJson, entry) && entry.IsObject())
        c = mesh::controls::Find(ShownControls(), entry.StringOr("control", ""));
    if (!c || c->kind == mesh::controls::Kind::Fk || !Keyable() || (_poseDragging && !_poseDragControl.empty() && _poseDragControl != c->name)) {
        if (_poseDragging) CancelPoseDrag();
        return;
    }
    if (commit) {
        _poseDragging = false;
        RunSkeletonOp(PoseOrKeyOp("[" + entryJson + "]"));
        CancelPoseDrag();
        return;
    }
    if (!_poseDragging) {
        // A slider's drag stops a press in the view; a gear's drag is that press.
        if ((_drag == Drag::Gizmo || _drag == Drag::JointPress) && !_curlDragging) CancelDrag();
        _poseStart = EditedPose();
        _poseDrag = _poseStart;
        _valuesStart = EditedValues();
        _poseDragging = true;
    }
    _poseDragControl = c->name;
    mesh::ControlValue v;
    v.control = c->name;
    if (const mesh::ControlValue* was = mesh::anim::ValueOf(_valuesStart, c->name)) v = *was;
    struct Field { const char* key; float* to; };
    const Field fields[] = {{"roll", &v.roll}, {"rock", &v.rock}, {"toeTap", &v.toeTap}, {"curl", &v.curl}, {"spread", &v.spread}};
    for (const Field& f : fields)
        if (const json::Value* x = entry.Find(f.key); x && x->IsNumber() && std::isfinite(x->AsNumber())) *f.to = static_cast<float>(x->AsNumber());
    _valuesDrag = _valuesStart;
    PutValue(_valuesDrag, v);
    mesh::anim::PoseWorld(*rig, ShownControls(), _poseStart, _valuesDrag, _poseDragWorld);
    if (!_skeletonNode.empty()) mesh::anim::SetLivePose(_skeletonNode, rig, _poseDragWorld);
    ++_poseDragTick;
    Repaint();
}

// The glass skinned with the shown pose, joint by joint name, again when the
// pose, the glass or the skeleton moved. At rest: the glass as it is.
void MeshViewElement::PoseTick() {
    const mesh::MeshEngine* glass = Engine();
    const mesh::MeshEngine* skeleton = SkeletonEngine();
    const mesh::MeshData* base = glass ? &glass->Data() : nullptr;
    const auto& rig = skeleton ? skeleton->Data().SharedRig() : nullptr;
    // An open keyed clip: its pose at the frame is the rig's live pose, so
    // the board, the Scene and this view all show it.
    if (_posing && rig && !_poseDragging && !_skeletonNode.empty() && OpenClip() && (_editLiveRig != rig.get() || _editLiveFrame != _editFrame)) {
        std::vector<double> world;
        mesh::anim::PoseWorld(*rig, ShownControls(), EditedPose(), EditedValues(), world);
        mesh::anim::SetLivePose(_skeletonNode, rig, world);
        _editLiveRig = rig.get();
        _editLiveFrame = _editFrame;
    }
    const mesh::anim::LivePose* shown = _posing && rig && !_poseDragging ? mesh::anim::ShowPose(_skeletonNode, rig) : nullptr;
    const bool posed = _posing && base && base->GetRig() && base->HasWeights() && rig && (_poseDragging || shown);
    if (!posed) {
        if (_posedGlass) {
            _posedGlass.reset();
            _posedGlassKey = 0;
            ++_poseRevision;
            Repaint();
        }
        return;
    }
    // Drag ticks are odd keys, shown versions even, so the two never meet.
    const uint64_t key = _poseDragging ? _poseDragTick * 2 + 1 : shown->version * 2;
    if (_posedGlass && key == _posedGlassKey && glass->ContentRevision() == _posedGlassContent && rig.get() == _posedGlassRig) return;
    const std::vector<double>& world = _poseDragging ? _poseDragWorld : shown->world;
    // The skeleton's matrices on the glass's joints: a joint the skeleton
    // lacks stays at rest. The glass keeps the rest places it was made
    // with, so each matrix carries the skeleton's place over to the glass's.
    const mesh::Rig& own = *base->GetRig();
    std::vector<double> glassWorld(own.joints.size() * 16, 0);
    for (size_t g = 0; g < own.joints.size(); ++g) {
        double* m = &glassWorld[g * 16];
        const int32_t s = rig->JointIndex(own.joints[g].name);
        if (s < 0 || world.size() < static_cast<size_t>(s + 1) * 16) {
            m[0] = m[5] = m[10] = m[15] = 1;
            for (int k = 0; k < 3; ++k) m[12 + k] = own.joints[g].at[k];
            continue;
        }
        std::copy_n(&world[static_cast<size_t>(s) * 16], 16, m);
        const float* rest = rig->joints[static_cast<size_t>(s)].at;
        const double shift[3] = {own.joints[g].at[0] - static_cast<double>(rest[0]), own.joints[g].at[1] - static_cast<double>(rest[1]),
                                 own.joints[g].at[2] - static_cast<double>(rest[2])};
        for (int k = 0; k < 3; ++k) m[12 + k] += m[k] * shift[0] + m[4 + k] * shift[1] + m[8 + k] * shift[2];
    }
    std::vector<float> positions;
    mesh::anim::SkinInto(*base, glassWorld, positions);
    if (!_posedGlass || glass->ContentRevision() != _posedGlassContent) _posedGlass = std::make_shared<mesh::MeshData>(*base);
    _posedGlass->SetPosedPositions(positions, base);
    _posedGlassKey = key;
    _posedGlassContent = glass->ContentRevision();
    _posedGlassRig = rig.get();
    ++_poseRevision;
    Repaint();
}

void MeshViewElement::PoseHover(double lx, double ly) {
    double pivot[3];
    const mesh::GizmoHandle handle = _tool != mesh::GizmoTool::Select && Pivot(pivot) ? mesh::HitGizmo(_tool, View(), pivot, lx, ly, FrameNow()) : mesh::GizmoHandle::None;
    if (handle != _hotHandle) {
        _hotHandle = handle;
        Repaint();
    }
    const int32_t control = handle == mesh::GizmoHandle::None ? ControlIndexAt(lx, ly) : -1;
    if (control != _controlHover) {
        _controlHover = control;
        Repaint();
    }
    if (handle != mesh::GizmoHandle::None) {
        if (_jointHover != -1) {
            _jointHover = -1;
            Repaint();
        }
        return;
    }
    UpdateJointHover(lx, ly);
}

void MeshViewElement::DrawControls(IRenderer& renderer, const Rect& r) {
    using mesh::controls::Kind;
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) return;
    const float ox = r.x, oy = r.y;
    const mesh::PickView v = View();
    // The bones, thin, under the controls: where the pose put the skeleton.
    const auto places = PosedPlaces();
    const std::vector<bool> loose = LooseJoints(*rig);
    const Color bone(0.92f, 0.92f, 0.95f, 0.45f), shadow(0, 0, 0, 0.55f);
    const double scale = OverlayScale();
    const float edge = OverlayEdge(scale), guideWidth = OverlayWidth(1.25f, scale);
    // A bone thins with its joints' own size (a finger's under a thigh's).
    const std::vector<double> radii = JointRadii(*rig);
    const double body = JointRadius();
    for (size_t i = 0; i < places.size() && i < rig->joints.size(); ++i) {
        const int32_t p = rig->joints[i].parent;
        if (p < 0 || loose[i]) continue;
        double x0, y0, x1, y1, d;
        if (!mesh::Project(_camera, v.Aspect(), v.width, v.height, places[static_cast<size_t>(p)].data(), x0, y0, d) ||
            !mesh::Project(_camera, v.Aspect(), v.width, v.height, places[i].data(), x1, y1, d)) continue;
        const double part = body > 0 ? std::min(radii[i], radii[static_cast<size_t>(p)]) / body : 1;
        const float boneWidth = OverlayWidth(1.5f, std::min(scale, kJointScreenCap) * part);
        PLine(renderer, static_cast<float>(x0), static_cast<float>(y0), static_cast<float>(x1), static_cast<float>(y1), boneWidth, bone, ox, oy);
    }
    // The selected hinge's axis and range, carried by its parent's turn so
    // the range holds still while the joint turns within it.
    if (_jointSel.size() == 1) {
        const int32_t i = rig->IndexOfJoint(_jointSel[0]);
        const std::vector<double> world = PosingWorld();
        if (i != -1 && static_cast<size_t>(i) < places.size() && world.size() >= places.size() * 16) {
            double carry[9] = {1, 0, 0, 0, 1, 0, 0, 0, 1};
            const int32_t p = rig->joints[static_cast<size_t>(i)].parent;
            if (p >= 0 && static_cast<size_t>(p) < places.size()) {
                const double* m = &world[static_cast<size_t>(p) * 16];
                for (int c = 0; c < 3; ++c)
                    for (int k = 0; k < 3; ++k) carry[c * 3 + k] = m[c * 4 + k];
            }
            DrawHingeGuide(renderer, r, static_cast<size_t>(i), places[static_cast<size_t>(i)].data(), carry);
        }
    }
    const auto& list = ShownControls();
    for (const ControlCurve& c : ControlCurves()) {
        const mesh::controls::Control& control = list[c.control];
        const uint32_t joint = rig->joints[static_cast<size_t>(c.joint)].id;
        const bool selected = control.kind == Kind::Fk ? _controlSel.empty() && std::find(_jointSel.begin(), _jointSel.end(), joint) != _jointSel.end()
                                                       : control.name == _controlSel;
        const bool hot = static_cast<int32_t>(c.control) == _controlHover;
        const mesh::Side side = mesh::controls::SideOf(*rig, control);
        Color colour = side == mesh::Side::Left ? Color(0.30f, 0.62f, 1.0f, 1) : side == mesh::Side::Right ? Color(1.0f, 0.36f, 0.36f, 1) : Color(1.0f, 0.84f, 0.25f, 1);
        if (hot && !selected) colour = Color(colour.r + (1 - colour.r) * 0.4f, colour.g + (1 - colour.g) * 0.4f, colour.b + (1 - colour.b) * 0.4f, 1);
        if (selected) colour = Color(1, 1, 1, 1);
        const float width = OverlayWidth(selected ? 3.5f : 2.5f, scale);
        // A pole's line to its limb's middle joint, faint, under the curves.
        if (c.guide.size() == 2) {
            PLine(renderer, c.guide[0][0], c.guide[0][1], c.guide[1][0], c.guide[1][1], guideWidth + edge, Color(0, 0, 0, 0.35f), ox, oy);
            PLine(renderer, c.guide[0][0], c.guide[0][1], c.guide[1][0], c.guide[1][1], guideWidth, Color(colour.r, colour.g, colour.b, 0.7f), ox, oy);
        }
        for (const auto& line : c.lines)
            for (size_t i = 1; i < line.size(); ++i) PLine(renderer, line[i - 1][0], line[i - 1][1], line[i][0], line[i][1], width + edge, shadow, ox, oy);
        for (const auto& line : c.lines)
            for (size_t i = 1; i < line.size(); ++i) PLine(renderer, line[i - 1][0], line[i - 1][1], line[i][0], line[i][1], width, colour, ox, oy);
    }
}

std::string MeshViewElement::ControlsStateJson() const {
    const mesh::Rig* rig = SkeletonRig();
    const auto& list = ShownControls();
    std::string s = "[";
    bool first = true;
    for (const ControlCurve& c : ControlCurves()) {
        char at[160];
        std::snprintf(at, sizeof at, ",\"x\":%.6g,\"y\":%.6g,\"cx\":%.6g,\"cy\":%.6g}", static_cast<double>(c.tip[0]), static_cast<double>(c.tip[1]), static_cast<double>(c.centre[0]), static_cast<double>(c.centre[1]));
        s += std::string(first ? "" : ",") + "{\"id\":" + std::to_string(list[c.control].id) + ",\"name\":" + json::Quote(list[c.control].name) + ",\"kind\":\"" +
             mesh::controls::KindName(list[c.control].kind) + "\",\"joint\":" + std::to_string(rig ? rig->joints[static_cast<size_t>(c.joint)].id : 0) + at;
        first = false;
    }
    return s + "]";
}

} // namespace magerie
