// Show Joints, the 3D editor's half of the joints (MeshViewElementJoints.cpp
// draws and picks them): with it on and no Skeleton editor, the joints drawn
// are the view's own mesh's rig, over the surface, read-only. A click on a
// joint selects it (Shift toggles), a click elsewhere lets it go; hovering
// one sends { type: "jointHover", id, name, x, y } for its name.
//
// The bend: with a joint selected and the Rotate tool, the gizmo sits on the
// joint and a drag turns it, everything below following, the skin bent by
// its weights through the engine's own posing (twist joints take their
// share). It is a pose shown, never kept: the mesh is untouched, no op runs
// and no step is made. Drags add up; Escape, an edit of the mesh or another
// mesh goes back to rest. On a mesh already posed (Pose Check's copy) the
// bend is on top of that pose.

#include "elements/MeshViewElement.h"

#include "json/Json.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshNav.h"
#include "mesh/MeshPick.h"
#include "mesh/MeshRegistry.h"
#include "mesh/MeshRig.h"

#include <array>
#include <cmath>
#include <cstdio>

namespace magerie {

namespace {

using Q = std::array<double, 4>;  // x, y, z, w

Q Mul(const Q& a, const Q& b) {
    return {a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
            a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
            a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
            a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]};
}

Q Conj(const Q& q) { return {-q[0], -q[1], -q[2], q[3]}; }

// The turn of a matrix's upper 3x3 (column major, as the gizmo's).
Q TurnOfMatrix(const double* m) {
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

bool Turned(const Q& q) { return std::fabs(q[0]) + std::fabs(q[1]) + std::fabs(q[2]) > 1e-9; }

} // namespace

void MeshViewElement::SetShowJoints(bool on) {
    if (!SetPainted(_showJoints, on)) return;
    if (_skeletonId.empty()) {
        if (_bending) CancelDrag();
        ClearBend();
        _jointHover = -1;
        if (!_jointSel.empty()) {
            _jointSel.clear();
            EmitJoints();
        }
    }
    Repaint();
}

bool MeshViewElement::OwnJoints() const {
    if (!_showJoints || !_skeletonId.empty()) return false;
    const mesh::MeshData* m = Mesh();
    return m && m->GetRig() && !m->GetRig()->joints.empty();
}

bool MeshViewElement::JointsShown() const { return !_skeletonId.empty() || OwnJoints(); }

// The selected joint (the last clicked) where it stands now, with Rotate.
bool MeshViewElement::BendPivot(double out[3]) const {
    if (_tool != mesh::GizmoTool::Rotate || _jointSel.empty() || !OwnJoints()) return false;
    const mesh::Rig* rig = Mesh()->GetRig();
    const int32_t j = rig->IndexOfJoint(_jointSel.back());
    if (j < 0) return false;
    for (int k = 0; k < 3; ++k) out[k] = rig->joints[static_cast<size_t>(j)].at[k];
    return true;
}

bool MeshViewElement::BeginBend(mesh::GizmoHandle handle, double lx, double ly) {
    double pivot[3];
    if (!BendPivot(pivot)) return false;
    if (!mesh::BeginGizmoDrag(_gizmo, _tool, handle, View(), pivot, lx, ly, FrameNow())) return false;
    _bendStart = _bendKeys;
    _bending = true;
    for (int i = 0; i < 16; ++i) _matrix[i] = (i % 5 == 0) ? 1.0 : 0.0;
    _hotHandle = handle;
    _drag = Drag::Gizmo;
    Repaint();
    return true;
}

// The drag's turn (_matrix) put on the selected joint: its world turn W
// becomes G W, so its key k (W = P k, P its parent's world turn) becomes
// P^-1 G P k, and every joint below follows by its parent.
void MeshViewElement::ApplyBend() {
    const mesh::MeshEngine* e = Engine();
    const mesh::Rig* rig = e ? e->Data().GetRig() : nullptr;
    if (!rig || _jointSel.empty()) return;
    const int32_t sel = rig->IndexOfJoint(_jointSel.back());
    if (sel < 0) return;
    const size_t n = rig->joints.size();
    std::vector<Q> keys = _bendStart;
    keys.resize(n, Q{0, 0, 0, 1});
    std::vector<Q> world(n);
    for (size_t j = 0; j < n; ++j) {
        const int32_t p = rig->joints[j].parent;
        world[j] = p >= 0 ? Mul(world[static_cast<size_t>(p)], keys[j]) : keys[j];
    }
    const size_t j = static_cast<size_t>(sel);
    const int32_t p = rig->joints[j].parent;
    const Q parent = p >= 0 ? world[static_cast<size_t>(p)] : Q{0, 0, 0, 1};
    keys[j] = Mul(Mul(Mul(Conj(parent), TurnOfMatrix(_matrix)), parent), keys[j]);
    RebuildBent(keys);
}

// RebuildBent kept the drag's keys as it went: they stay.
void MeshViewElement::CommitBend() {
    _bending = false;
    _bendStart.clear();
    Repaint();
}

void MeshViewElement::CancelBend() {
    _bending = false;
    const std::vector<Q> keys = _bendStart;
    _bendStart.clear();
    if (keys.empty()) ClearBend();
    else RebuildBent(keys);
}

void MeshViewElement::ClearBend() {
    _bendKeys.clear();
    _bendStart.clear();
    _bending = false;
    _bent.reset();
    MarkRenderDirty();
    Repaint();
}

// The bent copy: the base mesh posed by `keys` (each joint's turn from its
// parent) through the engine's skinning, its joints where the pose puts them.
void MeshViewElement::RebuildBent(const std::vector<Q>& keys) {
    const mesh::MeshEngine* e = Engine();
    const mesh::MeshData* base = e ? &e->Data() : nullptr;
    const mesh::Rig* rig = base ? base->GetRig() : nullptr;
    if (!rig || !base->HasWeights()) return;
    mesh::Clip clip;
    clip.name = "bend";
    clip.frames = 1;
    bool any = false;
    for (size_t j = 0; j < keys.size() && j < rig->joints.size(); ++j) {
        if (!Turned(keys[j])) continue;
        mesh::Track t;
        t.joint = static_cast<int32_t>(j);
        for (double c : keys[j]) t.keys.push_back(static_cast<float>(c));
        clip.rotations.push_back(std::move(t));
        any = true;
    }
    _bendKeys = keys;
    if (!any) {
        _bendKeys.clear();
        if (_bent) {
            _bent.reset();
            Repaint();
        }
        return;
    }
    const std::vector<float> posed = mesh::PosedPositions(*base, &clip, 0);
    const std::vector<double> frame = mesh::PoseFrame(*rig, &clip, 0);
    auto bent = std::make_shared<mesh::MeshData>(*base);
    auto& verts = bent->MutableVertices();
    for (size_t v = 0; v < verts.size() && v * 3 + 2 < posed.size(); ++v)
        for (size_t k = 0; k < 3; ++k) verts[v].co[k] = posed[v * 3 + k];
    auto moved = std::make_shared<mesh::Rig>(*rig);
    for (size_t j = 0; j < moved->joints.size() && j * 16 + 14 < frame.size(); ++j)
        for (size_t k = 0; k < 3; ++k) moved->joints[j].at[k] = static_cast<float>(frame[j * 16 + 12 + k]);
    bent->SetRig(moved);
    _bent = std::move(bent);
    ++_poseRevision;
    _bentRevision = e->Revision();
    _bentContent = e->ContentRevision();
    Repaint();
}

// An edit of the mesh goes back to rest; a selection change (the same
// content) re-bends the new revision so its flags show.
void MeshViewElement::KeepBentCurrent() {
    const mesh::MeshEngine* e = Engine();
    if (!_bent || !e) return;
    if (e->ContentRevision() != _bentContent) {
        if (_bending) CancelDrag();
        ClearBend();
    } else if (e->Revision() != _bentRevision) {
        RebuildBent(_bendKeys);
    }
}

size_t MeshViewElement::BentCount() const {
    size_t n = 0;
    for (const Q& q : _bendKeys) n += Turned(q) ? 1 : 0;
    return n;
}

void MeshViewElement::EmitJointHover() {
    const mesh::Rig* rig = SkeletonRig();
    if (!rig || _jointHover < 0 || static_cast<size_t>(_jointHover) >= rig->joints.size()) {
        Emit("{\"type\":\"jointHover\",\"id\":0}");
        return;
    }
    const mesh::Joint& j = rig->joints[static_cast<size_t>(_jointHover)];
    const mesh::PickView v = View();
    const double at[3] = {j.at[0], j.at[1], j.at[2]};
    double x = 0, y = 0, depth = 0;
    mesh::Project(_camera, v.Aspect(), v.width, v.height, at, x, y, depth);
    char pos[64];
    std::snprintf(pos, sizeof pos, ",\"x\":%.6g,\"y\":%.6g", x, y);
    Emit("{\"type\":\"jointHover\",\"id\":" + std::to_string(j.id) + ",\"name\":" + json::Quote(j.name) + pos + "}");
}

} // namespace magerie
