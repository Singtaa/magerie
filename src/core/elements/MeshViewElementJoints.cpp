// The Skeleton editor's half of the 3D viewport (docs/design/3d-rigging-plan.md
// section 2): with a skeleton set (SetSkeleton), the mesh this view draws is
// the glass body (the meshes that wear the skeleton, joined, see-through),
// and the skeleton's joints draw over it: a ball at each joint, a bone to its
// parent, sized by the skeleton, not the zoom. Selected joints are orange; a
// left joint is tinted warm and a right one cool (the side is the name's).
// A joint no vertex leans on, with none below it that does (a socket, a
// helper), is a small dot with no bone: it can rest far from its parent (a
// hand socket at the feet), and a bone there reads as a broken skeleton.
// Its parent's only child keeps the bone, the end giving that bone its length.
//
// A click on a joint selects it (Shift toggles), a click on empty glass
// clears the selection; a drag on a joint moves the selection in the view's
// plane through it, the twins mirrored under Symmetry X, the children
// following (Cmd-drag, Ctrl on Windows: the joints alone, a pivot moved
// with its children staying), as one moveJoints op. The Joint tool clicks joints in: one
// pushed to the middle of the body under the pointer (between where the ray
// enters the glass and leaves the submesh it entered; on the plane through the last joint when it
// meets none), the child of the selected joint, the new one selected so the
// next click continues the chain. Each edit is one op on the skeleton's
// engine mesh and one { type: "edit", label } to JS; a selection change sends
// { type: "joints", ids }. Picking hands out a typed handle for rig controls
// later: today the only kind is a joint.

#include "elements/MeshViewElement.h"

#include "json/Json.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshNav.h"
#include "mesh/MeshPick.h"
#include "mesh/MeshRegistry.h"
#include "mesh/MeshRig.h"
#include "renderer/IRenderer.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace magerie {

namespace {

constexpr double kJointDragThreshold = 3.0;

std::string JNum(double v) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%.6g", v);
    return buf;
}

std::string JIds(const std::vector<uint32_t>& ids) {
    std::string s = "[";
    for (size_t i = 0; i < ids.size(); ++i) s += (i ? "," : "") + std::to_string(ids[i]);
    return s + "]";
}

// The ids an op's answer lists under "joints".
std::vector<uint32_t> AnsweredJoints(const std::string& result) {
    std::vector<uint32_t> out;
    const size_t at = result.find("\"joints\":[");
    if (at == std::string::npos) return out;
    const char* p = result.c_str() + at + 10;
    while (*p && *p != ']') {
        char* end = nullptr;
        const unsigned long v = std::strtoul(p, &end, 10);
        if (end == p) break;
        out.push_back(static_cast<uint32_t>(v));
        p = end;
        if (*p == ',') ++p;
    }
    return out;
}

void Disc(IRenderer& renderer, float x, float y, float radius, const Color& c, float ox, float oy) {
    constexpr int kSides = 18;
    float v[(kSides + 1) * 2];
    uint32_t idx[kSides * 3];
    v[0] = x;
    v[1] = y;
    for (int i = 0; i < kSides; ++i) {
        const float a = 6.2831853f * static_cast<float>(i) / kSides;
        v[2 + i * 2] = x + radius * std::cos(a);
        v[3 + i * 2] = y + radius * std::sin(a);
        idx[i * 3] = 0;
        idx[i * 3 + 1] = 1 + static_cast<uint32_t>(i);
        idx[i * 3 + 2] = 1 + static_cast<uint32_t>((i + 1) % kSides);
    }
    renderer.DrawTriangles(v, kSides + 1, idx, kSides * 3, c, ox, oy);
}

/** v turned by the unit quaternion q (x, y, z, w). */
void QuatApply(const float q[4], const double v[3], double out[3]) {
    const double x = q[0], y = q[1], z = q[2], w = q[3];
    const double t[3] = {2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])};
    out[0] = v[0] + w * t[0] + (y * t[2] - z * t[1]);
    out[1] = v[1] + w * t[1] + (z * t[0] - x * t[2]);
    out[2] = v[2] + w * t[2] + (x * t[1] - y * t[0]);
}

double Length3(const double v[3]) { return std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); }

void Line(IRenderer& renderer, float x0, float y0, float x1, float y1, float width, const Color& c, float ox, float oy) {
    const float dx = x1 - x0, dy = y1 - y0, len = std::sqrt(dx * dx + dy * dy);
    if (len < 1e-3f) return;
    const float nx = -dy / len * width * 0.5f, ny = dx / len * width * 0.5f;
    const float v[8] = {x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny};
    const uint32_t idx[6] = {0, 1, 2, 0, 2, 3};
    renderer.DrawTriangles(v, 4, idx, 6, c, ox, oy);
}

} // namespace

void MeshViewElement::SetSkeleton(const std::string& id) {
    if (!SetPainted(_skeletonId, id)) return;
    _jointSel.clear();
    _jointHover = -1;
    _overlayDirty = true;
    Repaint();
}

void MeshViewElement::SetJointTool(bool on) {
    SetPainted(_jointTool, on);
}

mesh::MeshEngine* MeshViewElement::SkeletonEngine() const {
    return s_registry && !_skeletonId.empty() ? s_registry->Get(_skeletonId) : nullptr;
}

// The Skeleton editor's skeleton, else under Show Joints the view's own
// mesh's rig (the bent copy's while a bend shows).
const mesh::Rig* MeshViewElement::SkeletonRig() const {
    if (_skeletonId.empty()) {
        const mesh::MeshData* m = _showJoints ? Mesh() : nullptr;
        return m ? m->GetRig() : nullptr;
    }
    const mesh::MeshEngine* e = SkeletonEngine();
    return e ? e->Data().GetRig() : nullptr;
}

std::vector<uint32_t> MeshViewElement::SelectedJoints() const {
    // The engine's, so a read straight after an undo sees it.
    const mesh::MeshEngine* e = JointsShown() ? JointEngine() : nullptr;
    return e ? LiveJoints(e->JointSelection()) : _jointSel;
}

void MeshViewElement::SelectJoints(const std::vector<uint32_t>& ids) {
    std::vector<uint32_t> kept;
    for (uint32_t id : LiveJoints(ids)) if (std::find(kept.begin(), kept.end(), id) == kept.end()) kept.push_back(id);
    SetJointSel(std::move(kept));
    Repaint();
}

mesh::MeshEngine* MeshViewElement::JointEngine() const {
    return _skeletonId.empty() ? Engine() : SkeletonEngine();
}

std::vector<uint32_t> MeshViewElement::LiveJoints(const std::vector<uint32_t>& ids) const {
    const mesh::Rig* rig = SkeletonRig();
    std::vector<uint32_t> out;
    for (uint32_t id : ids) if (rig && rig->IndexOfJoint(id) != -1) out.push_back(id);
    return out;
}

void MeshViewElement::SetJointSel(std::vector<uint32_t> next, bool commit) {
    // A joint picked lets a picked control go, in the same step.
    if (!next.empty() && !_controlSel.empty()) SetControlSel("", false);
    if (mesh::MeshEngine* e = JointEngine()) {
        // Ids missing from the rig stay in the engine's selection (an undo
        // of their removal brings them back selected), so a step holds only
        // what the person changed.
        std::vector<uint32_t> full = next;
        const std::vector<uint32_t> live = LiveJoints(e->JointSelection());
        for (uint32_t id : e->JointSelection()) {
            if (std::find(live.begin(), live.end(), id) == live.end() && std::find(full.begin(), full.end(), id) == full.end()) full.push_back(id);
        }
        e->SetJointSelection(std::move(full));
        if (commit) e->CommitSelection();
    }
    if (next == _jointSel) return;
    _jointSel = std::move(next);
    _overlayDirty = true;
    EmitJoints();
}

void MeshViewElement::SyncJoints() {
    const mesh::MeshEngine* e = JointsShown() ? JointEngine() : nullptr;
    if (!e) return;
    // The picked control as the history has it (an undo of a pick).
    if (e->Control() != _controlSel) {
        _controlSel = e->Control();
        _overlayDirty = true;
        Emit("{\"type\":\"control\",\"name\":" + json::Quote(_controlSel) + "}");
        Repaint();
    }
    std::vector<uint32_t> now = LiveJoints(e->JointSelection());
    if (now == _jointSel) return;
    _jointSel = std::move(now);
    _overlayDirty = true;
    EmitJoints();
}

void MeshViewElement::EmitJoints() {
    Emit("{\"type\":\"joints\",\"ids\":" + JIds(_jointSel) + "}");
}

void MeshViewElement::SetOverlayWorld(bool world) {
    if (!SetPainted(_overlayWorld, world)) return;
    _jointHover = -1;
    _controlHover = -1;
    Repaint();
}

void MeshViewElement::SetOverlayMul(double mul) {
    mul = std::isfinite(mul) ? std::clamp(mul, 0.5, 3.0) : 1.0;
    if (!SetPainted(_overlayMul, mul)) return;
    _jointHover = -1;
    _controlHover = -1;
    Repaint();
}

// The px 1.2% of the skeleton's height spans at its middle through
// `camera` (0 with no skeleton or behind the camera): the overlays' unit.
double MeshViewElement::OverlayUnit(const mesh::OrbitCamera& camera) const {
    const mesh::Rig* rig = SkeletonRig();
    if (!rig || rig->joints.empty()) return 0;
    double lo = 1e300, hi = -1e300, cx = 0, cy = 0, cz = 0;
    for (const mesh::Joint& j : rig->joints) {
        lo = std::min(lo, static_cast<double>(j.at[1]));
        hi = std::max(hi, static_cast<double>(j.at[1]));
        cx += j.at[0];
        cy += j.at[1];
        cz += j.at[2];
    }
    const double n = static_cast<double>(rig->joints.size());
    const double c[3] = {cx / n, cy / n, cz / n};
    const double size = std::max(hi - lo, 0.05) * 0.012;
    const mesh::PickView v = View();
    const mesh::CameraBasis b = mesh::BasisOf(camera);
    const double q[3] = {c[0] + b.right[0] * size, c[1] + b.right[1] * size, c[2] + b.right[2] * size};
    double x0, y0, d0, x1, y1, d1;
    if (!mesh::Project(camera, v.Aspect(), v.width, v.height, c, x0, y0, d0) || !mesh::Project(camera, v.Aspect(), v.width, v.height, q, x1, y1, d1)) return 0;
    return std::hypot(x1 - x0, y1 - y0);
}

// The unit at the framing the editor opens with (Frame's fit of the
// skeleton and its body), so the World look there is the Screen look.
double MeshViewElement::OverlayRefUnit() const {
    double mn[3], mx[3];
    if (!SkeletonFrameBounds(Mesh(), mn, mx)) return 0;
    // A's framing under the title bar (not the dock, which comes and goes
    // with Animate: the overlays keep their size across the switch).
    const mesh::PickView view = View();
    const double top = view.height > 0 ? std::min(_frameInsetTop, view.height) / view.height : 0.0;
    mesh::OrbitCamera fit = _camera;
    mesh::FrameBounds(fit, mn, mx, view.Aspect(), top);
    return OverlayUnit(fit);
}

// World: how much larger the skeleton is on screen than at the opening
// framing, so its overlays grow and shrink with the body. Screen: 1.
double MeshViewElement::OverlayScale() const {
    if (!_overlayWorld) return 1;
    const double ref = OverlayRefUnit(), now = OverlayUnit(_camera);
    return ref > 1e-6 && now > 0 ? now / ref : 1;
}

// A line's width: its Screen px times the user's Overlay Scale and, in
// World, the zoom's scale, never under a 1 px hairline.
float MeshViewElement::OverlayWidth(float px, double scale) const {
    px *= static_cast<float>(_overlayMul);
    return _overlayWorld ? std::max(1.0f, px * static_cast<float>(scale)) : px;
}

// A dark edge's extra width: 2 px in Screen, thinner with a zoomed-out World.
float MeshViewElement::OverlayEdge(double scale) const {
    return _overlayWorld ? static_cast<float>(std::clamp(2.0 * scale, 0.75, 2.0)) : 2.0f;
}

double MeshViewElement::JointRadius() const {
    // The body-level ball, about 1.2% of the skeleton's height across.
    // Screen: from 3 to 9 px at any zoom. World: that size at the opening
    // framing, scaled with the zoom, from 1.5 px to twice the opening size.
    const double now = OverlayUnit(_camera);
    if (now <= 0) return 5;
    // All of it times the user's Overlay Scale (the 1.5 px floor aside).
    if (!_overlayWorld) return std::clamp(now, 3.0, 9.0) * _overlayMul;
    const double ref = OverlayRefUnit();
    if (ref <= 1e-6) return std::clamp(now, 3.0, 9.0) * _overlayMul;
    const double open = std::clamp(ref, 3.0, 9.0) * _overlayMul;
    return std::clamp(open * now / ref, 1.5, open * kJointScreenCap);
}

// A joint dot's grab area: its ball and 4 px, at least 8 px on screen.
double MeshViewElement::JointReach() const {
    return std::max(JointRadius() + 4, 8.0);
}

// Each joint's ball on screen, in px. Screen: the body-level ball for all.
// World: sized from the joint's own bones, as a bone display is: from its
// shortest link (to its parent or a child), between a floor and the
// body-level ball, so a hip keeps the body's ball and a finger joint gets a
// finger-sized one that never reaches its neighbour. Then the same floor
// and on-screen cap as the body-level ball.
std::vector<double> MeshViewElement::JointRadii(const mesh::Rig& rig) const {
    const size_t n = rig.joints.size();
    const double body = JointRadius();
    std::vector<double> out(n, body);
    if (!_overlayWorld || n == 0) return out;
    const double now = OverlayUnit(_camera), ref = OverlayRefUnit();
    if (now <= 0 || ref <= 1e-6) return out;
    double lo = 1e300, hi = -1e300;
    for (const mesh::Joint& j : rig.joints) {
        lo = std::min(lo, static_cast<double>(j.at[1]));
        hi = std::max(hi, static_cast<double>(j.at[1]));
    }
    // The body-level ball in world units, and px per world unit now.
    const double unit = std::max(hi - lo, 0.05) * 0.012;
    const double open = std::clamp(ref, 3.0, 9.0);
    const double bodyWorld = unit * open / ref, pxPerWorld = now / unit * _overlayMul;
    const std::vector<bool> loose = LooseJoints(rig);
    std::vector<double> link(n, 1e300);
    for (size_t i = 0; i < n; ++i) {
        const int32_t p = rig.joints[i].parent;
        if (p < 0 || static_cast<size_t>(p) >= n) continue;
        const float* a = rig.joints[i].at;
        const float* b = rig.joints[static_cast<size_t>(p)].at;
        const double len = std::sqrt(static_cast<double>(a[0] - b[0]) * (a[0] - b[0]) + static_cast<double>(a[1] - b[1]) * (a[1] - b[1]) + static_cast<double>(a[2] - b[2]) * (a[2] - b[2]));
        if (len < 1e-6) continue;  // a joint on its parent says nothing of size
        link[i] = std::min(link[i], len);
        link[static_cast<size_t>(p)] = std::min(link[static_cast<size_t>(p)], len);
    }
    for (size_t i = 0; i < n; ++i) {
        // A link four body balls long or more keeps the body's ball; under
        // that the ball falls off faster than the link, so a finger's is a
        // small part of its bone.
        const double part = link[i] > 1e299 ? 1 : std::clamp(std::pow(link[i] * kJointBoneFraction / bodyWorld, kJointFalloff), kJointWorldFloor, 1.0);
        // And never past a part of the way to the nearest other joint (the
        // next finger's knuckle), so two balls cannot meet.
        double near = 1e300;
        for (size_t k = 0; k < n; ++k) {
            // A helper off the chain (a socket by a knuckle) is no neighbour.
            if (k == i || (loose[k] && !loose[i])) continue;
            const float* a = rig.joints[i].at;
            const float* b = rig.joints[k].at;
            const double d = std::sqrt(static_cast<double>(a[0] - b[0]) * (a[0] - b[0]) + static_cast<double>(a[1] - b[1]) * (a[1] - b[1]) + static_cast<double>(a[2] - b[2]) * (a[2] - b[2]));
            if (d >= 1e-6) near = std::min(near, d);
        }
        const double world = std::max(std::min(bodyWorld * part, near * kJointNeighbourFraction), bodyWorld * kJointWorldFloor);
        out[i] = std::clamp(world * pxPerWorld, 1.5, open * kJointScreenCap * _overlayMul);
    }
    return out;
}

// Where each joint is drawn: its rest place, moved by the drag in flight
// (the selection by _jointMove, twins mirrored, children following).
std::vector<std::array<double, 3>> MeshViewElement::JointPlaces() const {
    if (_posing) return PosedPlaces();
    std::vector<std::array<double, 3>> out;
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) return out;
    const size_t n = rig->joints.size();
    out.resize(n);
    std::vector<int> moved(n, 0);
    if (_jointDragging) {
        for (uint32_t id : _jointSel) {
            const int32_t i = rig->IndexOfJoint(id);
            if (i != -1) moved[static_cast<size_t>(i)] = 1;
        }
        if (_symmetry == 0) {
            for (size_t i = 0; i < n; ++i) {
                if (moved[i] != 1) continue;
                const std::string twin = mesh::TwinName(rig->joints[i].name);
                const int32_t t = twin.empty() ? -1 : rig->JointIndex(twin);
                if (t != -1 && moved[static_cast<size_t>(t)] == 0) moved[static_cast<size_t>(t)] = 2;
            }
        }
    }
    for (size_t i = 0; i < n; ++i) {
        const mesh::Joint& j = rig->joints[i];
        // Cmd-drag (Ctrl on Windows) moves the joints alone: a pivot, the children staying.
        if (_jointDragging && !moved[i] && j.parent != -1 && !Modifier::IsCommandKey(_jointDownModifiers)) moved[i] = moved[static_cast<size_t>(j.parent)];
        const double sx = moved[i] == 2 ? -1 : 1;
        for (int k = 0; k < 3; ++k) out[i][static_cast<size_t>(k)] = j.at[k] + (moved[i] ? _jointMove[k] * (k == 0 ? sx : 1) : 0);
    }
    return out;
}

int32_t MeshViewElement::JointAt(double lx, double ly) const {
    if (_posing) return ControlAt(lx, ly);
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) return -1;
    const mesh::PickView v = View();
    const std::vector<double> radii = JointRadii(*rig);
    int32_t best = -1;
    double bestD = 1e300, bestDepth = 1e300;
    const auto places = JointPlaces();
    for (size_t i = 0; i < places.size() && i < radii.size(); ++i) {
        double sx, sy, depth;
        if (!mesh::Project(_camera, v.Aspect(), v.width, v.height, places[i].data(), sx, sy, depth)) continue;
        const double d = std::hypot(sx - lx, sy - ly);
        // Within the joint's own grab area: its ball and 4 px, at least 8 px.
        if (d >= std::max(radii[i] + 4, 8.0)) continue;
        // The nearest on screen; a tie (a twin behind) goes to the nearer.
        if (d < bestD - 0.5 || (d < bestD + 0.5 && depth < bestDepth)) {
            best = static_cast<int32_t>(i);
            bestD = d;
            bestDepth = depth;
        }
    }
    return best;
}

bool MeshViewElement::JointsPointerDown(double lx, double ly, uint32_t modifiers) {
    if (_posing) return PosePointerDown(lx, ly, modifiers);
    const mesh::Rig* rig = SkeletonRig();
    const int32_t at = JointAt(lx, ly);
    _jointPress = at != -1 && rig ? rig->joints[static_cast<size_t>(at)].id : 0;
    _jointDownModifiers = modifiers;
    _jointDragging = false;
    for (double& c : _jointMove) c = 0;
    _drag = _jointPress ? Drag::JointPress : Drag::JointEmpty;
    return true;
}

bool MeshViewElement::ViewPlaneHit(const double through[3], double lx, double ly, double out[3]) const {
    const mesh::PickView v = View();
    double o[3], d[3];
    mesh::RayAt(_camera, v.Aspect(), v.width, v.height, lx, ly, o, d);
    const mesh::CameraBasis b = mesh::BasisOf(_camera);
    const double denom = d[0] * b.forward[0] + d[1] * b.forward[1] + d[2] * b.forward[2];
    if (std::fabs(denom) < 1e-9) return false;
    const double t = ((through[0] - o[0]) * b.forward[0] + (through[1] - o[1]) * b.forward[1] + (through[2] - o[2]) * b.forward[2]) / denom;
    for (int k = 0; k < 3; ++k) out[k] = o[k] + d[k] * t;
    return true;
}

void MeshViewElement::JointsPointerMove(double lx, double ly) {
    if (_posing) {
        PosePointerMove(lx, ly);
        return;
    }
    if (_drag != Drag::JointPress || _skeletonId.empty() || _posing) return;  // Show Joints' and Animate's are read-only
    const mesh::Rig* rig = SkeletonRig();
    if (!rig) return;
    if (!_jointDragging) {
        if (std::hypot(lx - _downX, ly - _downY) < kJointDragThreshold) return;
        // A drag on a joint outside the selection moves that joint alone.
        if (std::find(_jointSel.begin(), _jointSel.end(), _jointPress) == _jointSel.end()) SetJointSel({_jointPress});
        _jointDragging = true;
    }
    const int32_t i = rig->IndexOfJoint(_jointPress);
    if (i == -1) return;
    const float* at = rig->joints[static_cast<size_t>(i)].at;
    const double through[3] = {at[0], at[1], at[2]};
    double from[3], to[3];
    if (!ViewPlaneHit(through, _downX, _downY, from) || !ViewPlaneHit(through, lx, ly, to)) return;
    for (int k = 0; k < 3; ++k) _jointMove[k] = to[k] - from[k];
    Repaint();
}

bool MeshViewElement::RunSkeletonOp(const std::string& opJson, std::string* result) {
    mesh::MeshEngine* e = SkeletonEngine();
    if (!e) return false;
    std::string out, error;
    bool edit = false;
    if (!e->Apply(opJson, out, edit, error)) return false;
    if (result) *result = out;
    if (edit) {
        std::string escaped;
        for (char ch : e->UndoLabel()) {
            if (ch == '"' || ch == '\\') escaped += '\\';
            escaped += ch;
        }
        Emit("{\"type\":\"edit\",\"label\":\"" + escaped + "\"}");
    }
    Repaint();
    return true;
}

void MeshViewElement::PlaceJoint(double lx, double ly) {
    const mesh::Rig* rig = SkeletonRig();
    const mesh::PickView v = View();
    double o[3], d[3];
    mesh::RayAt(_camera, v.Aspect(), v.width, v.height, lx, ly, o, d);
    double at[3];
    bool placed = false;
    // The middle of the glass under the pointer: where the ray enters it and
    // where it leaves the submesh it entered (a ray cast back from beyond the
    // far side onto that submesh's faces), so a lamp's arm in front of its
    // base takes the joint inside the arm; a one-piece body, its whole depth.
    if (const mesh::MeshData* m = Mesh(); m && !m->Faces().empty()) {
        double tIn = 0;
        if (const int32_t entered = mesh::RayFace(*m, o, d, tIn); entered != mesh::kNone) {
            const double far = tIn + 2 * mesh::BoundsRadius(*m) + 1;
            const double back[3] = {o[0] + d[0] * far, o[1] + d[1] * far, o[2] + d[2] * far};
            const double rev[3] = {-d[0], -d[1], -d[2]};
            double tOut = 0;
            const int32_t part = m->Faces()[static_cast<size_t>(entered)].material;
            const double tExit = mesh::RayFace(*m, back, rev, tOut, part) != mesh::kNone ? far - tOut : tIn;
            const double t = (tIn + std::max(tIn, tExit)) / 2;
            for (int k = 0; k < 3; ++k) at[k] = o[k] + d[k] * t;
            placed = true;
        }
    }
    // Else on the view's plane through the selected joint (or the origin).
    const int32_t parent = rig && _jointSel.size() == 1 ? rig->IndexOfJoint(_jointSel[0]) : -1;
    if (!placed) {
        double through[3] = {0, 0, 0};
        if (parent != -1) for (int k = 0; k < 3; ++k) through[k] = rig->joints[static_cast<size_t>(parent)].at[k];
        if (!ViewPlaneHit(through, lx, ly, at)) return;
    }
    // Under Symmetry X a joint within a centimetre of the middle sits on it.
    const bool mirror = _symmetry == 0 && std::fabs(at[0]) > 0.01;
    if (_symmetry == 0 && !mirror) at[0] = 0;
    std::string op = "{\"op\":\"addJoint\",\"at\":[" + JNum(at[0]) + "," + JNum(at[1]) + "," + JNum(at[2]) + "]";
    if (parent != -1) op += ",\"parent\":" + std::to_string(rig->joints[static_cast<size_t>(parent)].id);
    if (mirror) op += ",\"mirror\":true";
    op += "}";
    std::string result;
    if (!RunSkeletonOp(op, &result)) return;
    const std::vector<uint32_t> made = AnsweredJoints(result);
    // The one on the pointer's side continues the chain.
    // It comes and goes with the addJoint's step: no step of its own.
    if (!made.empty()) {
        SetJointSel({made[0]}, false);
        if (mesh::MeshEngine* e = JointEngine()) e->KeepSelection();
    }
}

void MeshViewElement::JointsPointerUp(Drag drag, double lx, double ly) {
    if (_posing) {
        PosePointerUp(drag, lx, ly);
        _jointPress = 0;
        Repaint();
        return;
    }
    const bool shift = (_jointDownModifiers & Modifier::Shift) != 0;
    if (drag == Drag::JointPress && _skeletonId.empty() && OwnJoints()) {
        // Show Joints: a press on a joint is a click, however far it went.
        _jointDragging = false;
    }
    if (drag == Drag::JointPress && _jointDragging) {
        _jointDragging = false;
        const double len = std::sqrt(_jointMove[0] * _jointMove[0] + _jointMove[1] * _jointMove[1] + _jointMove[2] * _jointMove[2]);
        if (len > 1e-7 && !_jointSel.empty()) {
            RunSkeletonOp("{\"op\":\"moveJoints\",\"joints\":" + JIds(_jointSel) + ",\"by\":[" + JNum(_jointMove[0]) + "," + JNum(_jointMove[1]) + "," +
                          JNum(_jointMove[2]) + "]" + (_symmetry == 0 ? ",\"mirror\":true" : "") +
                          (Modifier::IsCommandKey(_jointDownModifiers) ? ",\"children\":\"stay\"" : "") + "}");
        }
        for (double& c : _jointMove) c = 0;
    } else if (drag == Drag::JointPress) {
        // A click on a joint: it alone, or Shift toggles it.
        std::vector<uint32_t> next = _jointSel;
        const auto found = std::find(next.begin(), next.end(), _jointPress);
        if (!shift) next = {_jointPress};
        else if (found != next.end()) next.erase(found);
        else next.push_back(_jointPress);
        if (next != _jointSel) SetJointSel(std::move(next));
    } else if (drag == Drag::JointEmpty) {
        if (_jointTool) PlaceJoint(lx, ly);
        else if (!shift && !_jointSel.empty()) SetJointSel({});
    }
    _jointPress = 0;
    Repaint();
}

std::string MeshViewElement::JointsEscape() {
    if (!_controlSel.empty()) {
        SetControlSel("");
        return "cleared";
    }
    if (_jointSel.empty()) return "none";
    SetJointSel({});
    Repaint();
    return "cleared";
}

void MeshViewElement::UpdateJointHover(double lx, double ly) {
    const int32_t at = JointAt(lx, ly);
    if (at == _jointHover) return;
    _jointHover = at;
    if (_skeletonId.empty()) EmitJointHover();
    Repaint();
}

void MeshViewElement::DrawJoints(IRenderer& renderer, const Rect& r) {
    const mesh::Rig* rig = SkeletonRig();
    if (!rig || rig->joints.empty() || _bare) return;
    if (_posing) {
        DrawControls(renderer, r);
        return;
    }
    const mesh::PickView v = View();
    const auto places = JointPlaces();
    const size_t n = places.size();
    std::vector<double> sx(n), sy(n);
    std::vector<bool> shown(n);
    for (size_t i = 0; i < n; ++i) {
        double depth;
        shown[i] = mesh::Project(_camera, v.Aspect(), v.width, v.height, places[i].data(), sx[i], sy[i], depth);
    }
    std::vector<bool> selected(n, false);
    for (uint32_t id : _jointSel) {
        const int32_t i = rig->IndexOfJoint(id);
        if (i != -1) selected[static_cast<size_t>(i)] = true;
    }
    const std::vector<bool> loose = LooseJoints(*rig);
    const float ox = r.x, oy = r.y;
    const std::vector<double> radii = JointRadii(*rig);
    const double scale = OverlayScale();
    const float edge = OverlayEdge(scale);
    const Color bone(0.92f, 0.92f, 0.95f, 0.8f), boneSel(1.0f, 0.62f, 0.16f, 0.95f), shadow(0, 0, 0, 0.55f);
    // Bones under the balls, each with a dark edge so it reads on glass.
    for (size_t i = 0; i < n; ++i) {
        const int32_t p = rig->joints[i].parent;
        if (p == -1 || loose[i] || !shown[i] || !shown[static_cast<size_t>(p)]) continue;
        const float x0 = static_cast<float>(sx[static_cast<size_t>(p)]), y0 = static_cast<float>(sy[static_cast<size_t>(p)]);
        const float x1 = static_cast<float>(sx[i]), y1 = static_cast<float>(sy[i]);
        // A bone as thick as the smaller of its two joints allows.
        const float thin = static_cast<float>(std::min(radii[i], radii[static_cast<size_t>(p)])) * 0.7f;
        const float width = _overlayWorld ? std::max(1.0f, thin) : thin;
        Line(renderer, x0, y0, x1, y1, width + edge, shadow, ox, oy);
        Line(renderer, x0, y0, x1, y1, width, selected[i] ? boneSel : bone, ox, oy);
    }
    if (_jointSel.size() == 1) {
        const int32_t i = rig->IndexOfJoint(_jointSel[0]);
        const double still[9] = {1, 0, 0, 0, 1, 0, 0, 0, 1};
        if (i != -1 && static_cast<size_t>(i) < n) DrawHingeGuide(renderer, r, static_cast<size_t>(i), places[static_cast<size_t>(i)].data(), still);
    }
    for (size_t i = 0; i < n; ++i) {
        if (!shown[i]) continue;
        const mesh::Side side = mesh::SideOf(rig->joints[i].name);
        // By side as Animate's controls are (left blue, right red, the animator's convention).
        Color fill = side == mesh::Side::Left ? Color(0.45f, 0.70f, 0.98f, 1) : side == mesh::Side::Right ? Color(0.98f, 0.55f, 0.50f, 1) : Color(0.92f, 0.92f, 0.95f, 1);
        if (selected[i]) fill = Color(1.0f, 0.62f, 0.16f, 1);
        const float x = static_cast<float>(sx[i]), y = static_cast<float>(sy[i]);
        const bool hot = static_cast<int32_t>(i) == _jointHover;
        const float radius = static_cast<float>(radii[i]);
        const float size = loose[i] ? radius * 0.55f : radius;
        Disc(renderer, x, y, size + (hot ? 1.5f : 0.75f) * edge, hot ? Color(1, 1, 1, 0.9f) : shadow, ox, oy);
        Disc(renderer, x, y, size, fill, ox, oy);
    }
}

void MeshViewElement::DrawHingeGuide(IRenderer& renderer, const Rect& r, size_t joint, const double origin[3], const double rot[9]) {
    const mesh::Rig* rig = SkeletonRig();
    if (!rig || joint >= rig->joints.size()) return;
    const mesh::Joint& j = rig->joints[joint];
    if (j.motion.kind != mesh::MotionKind::Hinge) return;
    const int axis = std::clamp(static_cast<int>(j.motion.axis), 0, 2);
    // The axis in the mesh's space: the joint's frame turned by its orient.
    double unit[3] = {0, 0, 0}, a[3];
    unit[axis] = 1;
    QuatApply(j.orient, unit, a);
    // Turn 0 points down the bone to its first child, else on along its
    // parent's bone; the arc runs from min to max about the axis from there.
    double ref[3] = {0, 0, 0}, len = 0;
    for (const mesh::Joint& c : rig->joints) {
        if (c.parent != static_cast<int32_t>(joint)) continue;
        for (int k = 0; k < 3; ++k) ref[k] = static_cast<double>(c.at[k]) - j.at[k];
        len = Length3(ref);
        break;
    }
    if (len < 1e-6 && j.parent >= 0 && static_cast<size_t>(j.parent) < rig->joints.size()) {
        const mesh::Joint& p = rig->joints[static_cast<size_t>(j.parent)];
        for (int k = 0; k < 3; ++k) ref[k] = static_cast<double>(j.at[k]) - p.at[k];
        len = Length3(ref);
    }
    const double along = ref[0] * a[0] + ref[1] * a[1] + ref[2] * a[2];
    for (int k = 0; k < 3; ++k) ref[k] -= a[k] * along;
    // A bone along the axis itself: the frame's next axis instead.
    if (Length3(ref) < 1e-6 * std::max(len, 1e-3)) {
        double next[3] = {0, 0, 0};
        next[(axis + 1) % 3] = 1;
        QuatApply(j.orient, next, ref);
    }
    const double refLen = Length3(ref);
    for (int k = 0; k < 3; ++k) ref[k] /= refLen;
    // Right-handed about the axis: a turn of t degrees takes ref to cos t ref + sin t (a x ref).
    const double b[3] = {a[1] * ref[2] - a[2] * ref[1], a[2] * ref[0] - a[0] * ref[2], a[0] * ref[1] - a[1] * ref[0]};
    const double radius = (len > 1e-6 ? len : 0.1) * 0.6;
    const mesh::PickView v = View();
    const auto onScreen = [&](const double dir[3], double scale, float& x, float& y) {
        double p[3], sx, sy, depth;
        for (int k = 0; k < 3; ++k) p[k] = origin[k] + scale * (rot[k] * dir[0] + rot[3 + k] * dir[1] + rot[6 + k] * dir[2]);
        if (!mesh::Project(_camera, v.Aspect(), v.width, v.height, p, sx, sy, depth)) return false;
        x = static_cast<float>(sx);
        y = static_cast<float>(sy);
        return true;
    };
    const double overlay = OverlayScale();
    const float edge = OverlayEdge(overlay), thick = OverlayWidth(2.5f, overlay), thin = OverlayWidth(1.5f, overlay);
    const Color colour = AxisColour(axis), shadow(0, 0, 0, 0.55f);
    const Color spoke(colour.r, colour.g, colour.b, 0.75f);
    const float ox = r.x, oy = r.y;
    // The axis: a line through the joint, the hinge's pin.
    const double back[3] = {-a[0], -a[1], -a[2]};
    float x0, y0, x1, y1;
    if (onScreen(back, radius * 0.7, x0, y0) && onScreen(a, radius * 0.7, x1, y1)) {
        Line(renderer, x0, y0, x1, y1, thick + edge, shadow, ox, oy);
        Line(renderer, x0, y0, x1, y1, thick, colour, ox, oy);
    }
    // The range: an arc, and a spoke to each end.
    const double kDeg = 3.14159265358979323846 / 180;
    // A hinge keeps its range on its own axis (MeshJoints.cpp, jointMotion).
    const double lo = j.motion.min[axis] * kDeg, hi = j.motion.max[axis] * kDeg;
    const int steps = std::max(2, static_cast<int>(std::ceil((hi - lo) / (5 * kDeg))));
    const auto at = [&](double t, float& x, float& y) {
        const double dir[3] = {std::cos(t) * ref[0] + std::sin(t) * b[0], std::cos(t) * ref[1] + std::sin(t) * b[1], std::cos(t) * ref[2] + std::sin(t) * b[2]};
        return onScreen(dir, radius, x, y);
    };
    const double zero[3] = {0, 0, 0};
    float cx, cy;
    if (!onScreen(zero, 0, cx, cy)) return;
    for (const double end : {lo, hi}) {
        float ex, ey;
        if (!at(end, ex, ey)) continue;
        Line(renderer, cx, cy, ex, ey, thin + edge, shadow, ox, oy);
        Line(renderer, cx, cy, ex, ey, thin, spoke, ox, oy);
    }
    float px = 0, py = 0;
    bool had = at(lo, px, py);
    for (int s = 1; s <= steps; ++s) {
        float x, y;
        const bool ok = at(lo + (hi - lo) * s / steps, x, y);
        if (had && ok) {
            Line(renderer, px, py, x, y, thick + edge, shadow, ox, oy);
            Line(renderer, px, py, x, y, thick, colour, ox, oy);
        }
        px = x;
        py = y;
        had = ok;
    }
}

std::vector<bool> MeshViewElement::LooseJoints(const mesh::Rig& rig) const {
    const size_t n = rig.joints.size();
    std::vector<bool> loose(n, false);
    // Only over a body weighted to this rig: with no weights yet (a
    // skeleton being built) every joint keeps its bone.
    const mesh::MeshData* body = Mesh();
    if (!body || !body->HasWeights() || !body->GetRig() || body->GetRig()->joints.size() != n) return loose;
    std::vector<bool> carries(n, false);
    for (const mesh::VertexWeights& w : body->Weights())
        for (int k = 0; k < 4; ++k)
            if (w.weight[k] > 1e-4f && w.joint[k] < n) carries[w.joint[k]] = true;
    // A joint carries when it or one below it does.
    const std::vector<bool> own = carries;
    for (size_t i = 0; i < n; ++i) {
        if (!own[i]) continue;
        for (int32_t p = rig.joints[i].parent; p >= 0 && static_cast<size_t>(p) < n && !carries[static_cast<size_t>(p)]; p = rig.joints[static_cast<size_t>(p)].parent)
            carries[static_cast<size_t>(p)] = true;
    }
    std::vector<uint32_t> children(n, 0);
    for (const mesh::Joint& j : rig.joints)
        if (j.parent >= 0 && static_cast<size_t>(j.parent) < n) ++children[static_cast<size_t>(j.parent)];
    for (size_t i = 0; i < n; ++i) {
        const int32_t p = rig.joints[i].parent;
        loose[i] = !carries[i] && p >= 0 && static_cast<size_t>(p) < n && children[static_cast<size_t>(p)] > 1;
    }
    return loose;
}

bool MeshViewElement::JointBounds(double mn[3], double mx[3]) const {
    const mesh::Rig* rig = SkeletonRig();
    if (!rig || rig->joints.empty()) return false;
    for (int k = 0; k < 3; ++k) {
        mn[k] = 1e300;
        mx[k] = -1e300;
    }
    for (const mesh::Joint& j : rig->joints)
        for (int k = 0; k < 3; ++k) {
            mn[k] = std::min(mn[k], static_cast<double>(j.at[k]));
            mx[k] = std::max(mx[k], static_cast<double>(j.at[k]));
        }
    return true;
}

bool MeshViewElement::SkeletonFrameBounds(const mesh::MeshData* body, double mn[3], double mx[3]) const {
    const bool joints = JointBounds(mn, mx);
    if (!body || body->Vertices().empty()) return joints;
    double bn[3], bx[3];
    body->Bounds(bn, bx);
    for (int k = 0; k < 3; ++k) {
        mn[k] = joints ? std::min(mn[k], bn[k]) : bn[k];
        mx[k] = joints ? std::max(mx[k], bx[k]) : bx[k];
    }
    return true;
}

std::string MeshViewElement::JointsStateJson() const {
    const mesh::Rig* rig = SkeletonRig();
    std::string s = "{\"selected\":" + JIds(_jointSel) + ",\"hover\":" +
                    (rig && _jointHover >= 0 && static_cast<size_t>(_jointHover) < rig->joints.size() ? std::to_string(rig->joints[static_cast<size_t>(_jointHover)].id) : std::string("0")) +
                    ",\"tool\":\"" + (_jointTool ? "joint" : "select") + "\",\"dragging\":" + (_jointDragging ? "true" : "false") + ",\"radius\":" + JNum(JointRadius()) +
                    ",\"reach\":" + JNum(JointReach()) + ",\"overlay\":\"" + (_overlayWorld ? "world" : "screen") + "\",\"lineWidth\":" + JNum(OverlayWidth(2.5f, OverlayScale())) +
                    ",\"controlReach\":" + JNum(ControlReach()) + ",\"overlayScale\":" + JNum(_overlayMul) +
                    ",\"own\":" + (OwnJoints() ? "true" : "false") + ",\"bent\":" + std::to_string(BentCount()) +
                    ",\"at\":{";
    // Each joint's place on screen, for tests and the agent.
    if (rig) {
        const mesh::PickView v = View();
        const auto places = JointPlaces();
        const std::vector<double> radii = JointRadii(*rig);
        bool first = true;
        for (size_t i = 0; i < places.size(); ++i) {
            double x, y, depth;
            if (!mesh::Project(_camera, v.Aspect(), v.width, v.height, places[i].data(), x, y, depth)) continue;
            s += std::string(first ? "" : ",") + "\"" + std::to_string(rig->joints[i].id) + "\":{\"x\":" + JNum(x) + ",\"y\":" + JNum(y) + ",\"r\":" + JNum(radii[i]) + "}";
            first = false;
        }
    }
    s += std::string("},\"view\":\"") + (_posing ? "animate" : "build") + "\"";
    if (_posing) s += ",\"control\":" + json::Quote(_controlSel) + ",\"controls\":" + ControlsStateJson();
    return s + "}";
}

} // namespace magerie
