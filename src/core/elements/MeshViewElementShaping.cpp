// The 3D viewport's shaping half (mesh/MeshShaping.h): soft selection over
// the gizmo's drags and the live Shrink/Fatten, its falloff drawn (Maya's
// colours on the vertices it reaches, Blender's circle round the pivot), the
// wheel resizing it mid-drag (Blender) or over the circle, the circle dragged
// to size it, and the gizmo's orientation (Global, Normal, Custom).

#include "elements/MeshViewElement.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshNav.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {

using mesh::EditMode;

namespace {

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", v);
    return buf;
}

int KindOf(EditMode mode) { return mode == EditMode::Vertex ? 0 : mode == EditMode::Edge ? 1 : 2; }

// A soft vertex's colour by its share (Maya's: yellow near, red, dark red
// at the edge of the reach).
uint8_t SoftColour(float w) {
    return w > 0.75f ? mesh::kGizmoSoft4 : w > 0.5f ? mesh::kGizmoSoft3 : w > 0.25f ? mesh::kGizmoSoft2 : mesh::kGizmoSoft1;
}

constexpr double kSoftMinRadius = 1e-3;
constexpr double kSoftMaxRadius = 1e4;
constexpr int kSoftRingSides = 72;
// How near the circle a press or the wheel takes it, in points.
constexpr double kSoftRingGrab = 7.0;

} // namespace

void MeshViewElement::SetSoftSelect(const mesh::SoftSelect& soft) {
    mesh::SoftSelect s = soft;
    s.radius = std::clamp(s.radius, kSoftMinRadius, kSoftMaxRadius);
    const bool same = s.on == _soft.on && s.radius == _soft.radius && s.falloff == _soft.falloff && s.connected == _soft.connected;
    if (same) return;
    _soft = s;
    _softKey = 0;
    if (_drag == Drag::Gizmo) ReplanSoft();
    if (_live && _live->name == "shrinkFatten") {
        _live->soft = _soft.on ? mesh::SoftJson(_soft) : std::string();
        _live->op.clear();  // shown again below
        if (const mesh::MeshEngine* e = Engine()) {
            if (!_typed.empty()) ApplyTyped();
            else mesh::UpdateLiveOp(*_live, e->Data(), View(), _pointerX, _pointerY);
        }
    }
    _overlayDirty = true;
    MarkRenderDirty();
    Repaint();
}

void MeshViewElement::SetOrientation(int orientation) {
    if (orientation < 0 || orientation > 2) return;
    if (!SetPainted(_orientation, orientation)) return;
    _frameKey = 0;
    _overlayDirty = true;
}

bool MeshViewElement::SetCustomOrientation() {
    const mesh::MeshData* m = Mesh();
    if (!m || _mode == EditMode::Object) return false;
    double axes[3][3];
    if (!mesh::SelectionFrame(*m, KindOf(_mode), axes)) return false;
    std::copy(&axes[0][0], &axes[0][0] + 9, &_custom[0][0]);
    _hasCustom = true;
    _orientation = 2;
    _frameKey = 0;
    _overlayDirty = true;
    MarkRenderDirty();
    Repaint();
    return true;
}

mesh::GizmoFrame MeshViewElement::FrameNow() const {
    if (_posing) return PoseGizmoFrame();
    if (_mode == EditMode::Object || _orientation == 0) return mesh::GizmoFrame();
    if (_orientation == 2) return _hasCustom ? mesh::GizmoFrame::Of(_custom) : mesh::GizmoFrame();
    // Normal: from the selection, kept until it or the mesh changes.
    const mesh::MeshEngine* e = Engine();
    if (!e) return mesh::GizmoFrame();
    const uint64_t key = e->Revision() * 8 + static_cast<uint64_t>(_mode);
    if (key != _frameKey) {
        double axes[3][3];
        _frame = mesh::SelectionFrame(e->Data(), KindOf(_mode), axes) ? mesh::GizmoFrame::Of(axes) : mesh::GizmoFrame();
        _frameKey = key;
    }
    return _frame;
}

// The soft move of the drag's selection, from the mesh as it was at the
// press; the matrix so far applied again.
// The preview's moving vertices at _matrix about the pivot, a soft one by
// its share.
void MeshViewElement::ApplyMatrix() {
    if (_bending) {
        ApplyBend();
        return;
    }
    if (_poseDragging) {
        ApplyPoseDrag();
        return;
    }
    if (!_preview) return;
    auto& verts = _preview->MutableVertices();
    const double* p = _gizmo.pivot;
    const double* m = _matrix;
    const mesh::WeightedMatrix soft(m);
    for (size_t k = 0; k < _moving.size(); ++k) {
        const double x = _movingStart[k * 3] - p[0], y = _movingStart[k * 3 + 1] - p[1], z = _movingStart[k * 3 + 2] - p[2];
        float* co = verts[static_cast<size_t>(_moving[k])].co;
        if (k < _movingWeight.size() && _movingWeight[k] < 1.0f) {
            const double rel[3] = {x, y, z};
            double o[3];
            soft.Apply(_movingWeight[k], rel, o);
            for (int c = 0; c < 3; ++c) co[c] = static_cast<float>(o[c] + p[c]);
            continue;
        }
        co[0] = static_cast<float>(m[0] * x + m[4] * y + m[8] * z + m[12] + p[0]);
        co[1] = static_cast<float>(m[1] * x + m[5] * y + m[9] * z + m[13] + p[1]);
        co[2] = static_cast<float>(m[2] * x + m[6] * y + m[10] * z + m[14] + p[2]);
    }
    if (!_mirror.leaders.empty()) mesh::FollowMirrored(verts, _symmetry, _mirror);
    Repaint();
}

void MeshViewElement::PlanSoftMove() {
    const mesh::MeshEngine* e = Engine();
    if (!e) return;
    const mesh::ShapeMove plan = mesh::PlanShapeMove(e->Data(), _movingSelected, _mode == EditMode::Object ? -1 : _symmetry, _soft);
    _moving = plan.leaders;
    _movingWeight = plan.weight;
    _mirror = plan.mirror;
    _movingMask.assign(e->Data().Vertices().size(), 0);
    for (int32_t i : plan.Touched()) _movingMask[static_cast<size_t>(i)] = 1;
    _movingStart.clear();
    for (int32_t i : _moving) {
        const float* co = e->Data().Vertices()[static_cast<size_t>(i)].co;
        _movingStart.insert(_movingStart.end(), {co[0], co[1], co[2]});
    }
}

void MeshViewElement::ReplanSoft() {
    const mesh::MeshEngine* e = Engine();
    if (!e || !_preview || _movingSelected.empty()) return;
    // Back to the press, then the new reach.
    _preview = std::make_shared<mesh::MeshData>(e->Data());
    if (_soft.on) {
        PlanSoftMove();
    } else {
        _movingWeight.clear();
        _mirror = {};
        _moving = _movingSelected;
        _movingMask.assign(e->Data().Vertices().size(), 0);
        if (_symmetry >= 0) {
            _mirror = mesh::PlanSymmetricMove(e->Data(), _symmetry, _moving);
            _moving = _mirror.leaders;
            for (int32_t t : _mirror.follower) if (t != mesh::kNone) _movingMask[static_cast<size_t>(t)] = 1;
        }
        _movingStart.clear();
        for (int32_t i : _moving) {
            _movingMask[static_cast<size_t>(i)] = 1;
            const float* co = e->Data().Vertices()[static_cast<size_t>(i)].co;
            _movingStart.insert(_movingStart.end(), {co[0], co[1], co[2]});
        }
    }
    ApplyMatrix();
}

bool MeshViewElement::SoftWheel(float dy) {
    if (!_soft.on) return false;
    const bool gizmo = _drag == Drag::Gizmo && !_movingSelected.empty();
    const bool live = _live && _live->name == "shrinkFatten";
    // Over the circle (there the wheel sizes it), else the wheel
    // moves the camera as ever.
    const bool ring = _drag == Drag::SoftRing || (_drag == Drag::None && !_live && _softRingHot);
    if (!gizmo && !live && !ring) return false;
    mesh::SoftSelect s = _soft;
    s.radius = std::clamp(s.radius * std::exp(-dy * 0.02), kSoftMinRadius, kSoftMaxRadius);
    SetSoftSelect(s);
    Emit("{\"type\":\"softRadius\",\"radius\":" + Num(_soft.radius) + "}");
    return true;
}

bool MeshViewElement::SoftRing(double& cx, double& cy, double& r, double& perMetre) const {
    if (!_soft.on || _bare || _uvView || _mode == EditMode::Object || _drag == Drag::Box) return false;
    double pivot[3];
    if (!Pivot(pivot)) return false;
    const mesh::PickView v = View();
    double depth;
    if (!mesh::Project(v.camera, v.Aspect(), v.width, v.height, pivot, cx, cy, depth)) return false;
    // A metre along the screen's right at the pivot's depth.
    const mesh::CameraBasis basis = mesh::BasisOf(_camera);
    const double edge[3] = {pivot[0] + basis.right[0], pivot[1] + basis.right[1], pivot[2] + basis.right[2]};
    double ex, ey, ed;
    if (!mesh::Project(v.camera, v.Aspect(), v.width, v.height, edge, ex, ey, ed)) return false;
    perMetre = std::hypot(ex - cx, ey - cy);
    r = _soft.radius * perMetre;
    return perMetre > 1e-9 && r >= 2;
}

bool MeshViewElement::OnSoftRing(double lx, double ly) const {
    double cx, cy, r, perMetre;
    if (!SoftRing(cx, cy, r, perMetre)) return false;
    return std::fabs(std::hypot(lx - cx, ly - cy) - r) <= kSoftRingGrab;
}

// A press on the circle: the drag sizes the reach (the white circle can be
// dragged), the gizmo keeping its own presses.
bool MeshViewElement::StartSoftRing(double lx, double ly) {
    double cx, cy, r, perMetre;
    if (!OnSoftRing(lx, ly) || !SoftRing(cx, cy, r, perMetre)) return false;
    _softRingGrab = r - std::hypot(lx - cx, ly - cy);
    _drag = Drag::SoftRing;
    SetSoftRingHot(true);
    return true;
}

void MeshViewElement::DragSoftRing(double lx, double ly) {
    double cx, cy, r, perMetre;
    if (!SoftRing(cx, cy, r, perMetre)) return;
    const double px = std::max(2.0, std::hypot(lx - cx, ly - cy) + _softRingGrab);
    mesh::SoftSelect s = _soft;
    s.radius = std::clamp(px / perMetre, kSoftMinRadius, kSoftMaxRadius);
    if (s.radius == _soft.radius) return;
    SetSoftSelect(s);
    Emit("{\"type\":\"softRadius\",\"radius\":" + Num(_soft.radius) + "}");
}

void MeshViewElement::SetSoftRingHot(bool hot) {
    if (!SetPainted(_softRingHot, hot)) return;
    _overlayDirty = true;
}

std::string MeshViewElement::SoftStateJson() const {
    const char* orientations[] = {"global", "normal", "custom"};
    double cx, cy, r, perMetre;
    const std::string ring = SoftRing(cx, cy, r, perMetre) ? "{\"x\":" + Num(cx) + ",\"y\":" + Num(cy) + ",\"r\":" + Num(r) + "}" : std::string("null");
    return ",\"soft\":{\"on\":" + std::string(_soft.on ? "true" : "false") + ",\"radius\":" + Num(_soft.radius) + ",\"falloff\":\"" +
           mesh::FalloffWord(_soft.falloff) + "\",\"connected\":" + (_soft.connected ? "true" : "false") + ",\"reached\":" +
           std::to_string(_softReached) + ",\"ring\":" + ring + ",\"ringHot\":" + (_softRingHot ? "true" : "false") +
           "},\"orientation\":\"" + orientations[_orientation] + "\"";
}

// The falloff on screen: a dot on each vertex it reaches, coloured by its
// share, and Blender's circle of the radius round the pivot.
void MeshViewElement::AppendSoftShapes(const double pivot[3]) {
    _softReached = 0;
    const mesh::MeshEngine* e = Engine();
    if (!e || !_soft.on || _bare || _mode == EditMode::Object) return;
    const mesh::PickView v = View();
    // Where the vertices are drawn: a drag's or a live op's preview.
    const mesh::MeshData& m = *Mesh();
    // The shares: the drag's own, else from the selection, kept until the
    // selection, the mesh or the soft settings change.
    std::vector<std::pair<int32_t, float>> reach;
    if (_drag == Drag::Gizmo && !_movingWeight.empty()) {
        for (size_t k = 0; k < _moving.size(); ++k)
            if (_movingWeight[k] < 1.0f) reach.push_back({_moving[k], _movingWeight[k]});
        for (size_t k = 0; k < _mirror.follower.size() && k < _movingWeight.size(); ++k) {
            const int32_t t = _mirror.follower[k];
            if (t != mesh::kNone && t != _mirror.leaders[k] && _movingWeight[k] < 1.0f) reach.push_back({t, _movingWeight[k]});
        }
    } else {
        const uint64_t key = e->Revision() * 16 + static_cast<uint64_t>(_mode) * 4 + static_cast<uint64_t>(_symmetry + 1);
        if (key != _softKey) {
            const std::vector<int32_t> sel = SelectedVertices();
            const mesh::ShapeMove plan = mesh::PlanShapeMove(e->Data(), sel, _symmetry, _soft);
            _softShares.clear();
            for (size_t k = 0; k < plan.leaders.size(); ++k) {
                if (plan.weight[k] >= 1.0f) continue;
                _softShares.push_back({plan.leaders[k], plan.weight[k]});
                if (k < plan.mirror.follower.size()) {
                    const int32_t t = plan.mirror.follower[k];
                    if (t != mesh::kNone && t != plan.leaders[k]) _softShares.push_back({t, plan.weight[k]});
                }
            }
            _softNormals = mesh::VertexNormals(e->Data());
            _softKey = key;
        }
        reach = _softShares;
    }
    _softReached = reach.size();
    const mesh::CameraBasis basis = mesh::BasisOf(_camera);
    for (const auto& [vi, w] : reach) {
        if (static_cast<size_t>(vi) >= m.Vertices().size()) continue;
        const float* co = m.Vertices()[static_cast<size_t>(vi)].co;
        // The far side's dots stay hidden, as its vertices do, save in X-ray.
        if (!_xray && static_cast<size_t>(vi) < _softNormals.size()) {
            const mesh::Vec3& n = _softNormals[static_cast<size_t>(vi)];
            const double to[3] = {_camera.ortho ? -basis.forward[0] : basis.eye[0] - co[0], _camera.ortho ? -basis.forward[1] : basis.eye[1] - co[1],
                                  _camera.ortho ? -basis.forward[2] : basis.eye[2] - co[2]};
            if (n[0] * to[0] + n[1] * to[1] + n[2] * to[2] < 0) continue;
        }
        const double p[3] = {co[0], co[1], co[2]};
        double sx, sy, depth;
        if (!mesh::Project(v.camera, v.Aspect(), v.width, v.height, p, sx, sy, depth)) continue;
        _gizmoShapes.dots.push_back({static_cast<float>(sx), static_cast<float>(sy), SoftColour(w)});
    }
    // The circle: the radius at the pivot's depth, gold while it is hovered
    // or dragged (a handle, as the gizmo's are).
    (void)pivot;
    double px, py, R, perMetre;
    if (!SoftRing(px, py, R, perMetre)) return;
    const bool hot = _softRingHot || _drag == Drag::SoftRing;
    const uint8_t colour = hot ? mesh::kGizmoActive : mesh::kGizmoSoftRing;
    const float width = hot ? 2.0f : 1.25f;
    // Under the gizmo's own lines.
    std::vector<mesh::GizmoShapes::Segment> ring;
    for (int i = 0; i < kSoftRingSides; ++i) {
        const double t0 = 6.283185307179586 * i / kSoftRingSides, t1 = 6.283185307179586 * (i + 1) / kSoftRingSides;
        ring.push_back({static_cast<float>(px + R * std::cos(t0)), static_cast<float>(py + R * std::sin(t0)),
                        static_cast<float>(px + R * std::cos(t1)), static_cast<float>(py + R * std::sin(t1)), width, colour});
    }
    _gizmoShapes.segments.insert(_gizmoShapes.segments.begin(), ring.begin(), ring.end());
}

} // namespace magerie
