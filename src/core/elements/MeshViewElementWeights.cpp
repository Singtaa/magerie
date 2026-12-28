// The weight brush in the 3D view (docs/design/3d-weight-brush.md 3): a left
// drag on the model paints the selected joint's weights, dab by dab, on a
// copy the engine shows as its draft (every view of the mesh redraws it), and
// lands as one paintWeights op holding each touched vertex's weights as the
// stroke left them, so what lands is what was drawn.

#include "elements/MeshViewElement.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshNav.h"
#include "mesh/MeshPick.h"
#include "mesh/MeshRig.h"
#include "mesh/MeshSides.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {

namespace {

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", std::isfinite(v) ? v : 0.0);
    return buf;
}

} // namespace

void MeshViewElement::SetWeightBrush(const WeightBrushSpec& spec) {
    if (!spec.on && _weightStroke) DropWeightStroke();
    _weightBrush = spec;
    _weightBrush.radius = std::clamp(spec.radius, 1.0, 2000.0);
    _weightBrush.strength = std::clamp(spec.strength, 0.0f, 1.0f);
    _weightBrush.value = std::clamp(spec.value, 0.0f, 1.0f);
    if (spec.on) UpdateHover(-1e9, -1e9);  // nothing hovers under a brush
    _overlayDirty = true;
    MarkRenderDirty();
}

void MeshViewElement::WeightPress(double lx, double ly, uint32_t modifiers) {
    if (OwnJoints() && JointAt(lx, ly) != -1) JointsPointerDown(lx, ly, modifiers);
    else if (StartWeightStroke(lx, ly)) _drag = Drag::WeightStroke;
}

bool MeshViewElement::StartWeightStroke(double lx, double ly) {
    if (!_weightBrush.on || !_sceneId.empty() || !_skeletonId.empty()) return false;
    mesh::MeshEngine* engine = Engine();
    if (!engine) return false;
    const mesh::MeshData& base = engine->Data();
    const mesh::Rig* rig = base.GetRig();
    const std::vector<uint32_t> picked = SelectedJoints();
    if (!rig || picked.empty()) return false;
    const int32_t joint = rig->IndexOfJoint(picked.back());
    if (joint < 0) return false;
    auto stroke = std::make_unique<WeightStroke>();
    stroke->draft = std::make_shared<mesh::MeshData>(base);
    stroke->joint = stroke->twin = static_cast<uint16_t>(joint);
    stroke->axis = _symmetry;
    if (_symmetry >= 0) {
        const mesh::JointPairs pairs = mesh::PairJoints(*rig, _symmetry);
        if (static_cast<size_t>(joint) < pairs.twin.size()) stroke->twin = pairs.twin[static_cast<size_t>(joint)];
        stroke->mirrored = true;
    }
    stroke->touched.assign(base.Vertices().size(), 0);
    stroke->lastX = lx;
    stroke->lastY = ly;
    _weightStroke = std::move(stroke);
    // A press off the model paints nothing; the stroke starts where it meets it.
    WeightDabAt(lx, ly);
    return true;
}

bool MeshViewElement::WeightDabAt(double lx, double ly) {
    WeightStroke* stroke = _weightStroke.get();
    mesh::MeshEngine* engine = Engine();
    const mesh::MeshData* shape = PaintBody();
    if (!stroke || !engine || !shape) return false;
    const mesh::PickView view = View();
    double o[3], d[3];
    mesh::RayAt(view.camera, view.Aspect(), view.width, view.height, lx, ly, o, d);
    double t = 0;
    if (mesh::RayFace(*shape, o, d, t) == mesh::kNone) return false;
    const double hit[3] = {o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]};
    // The radius in points, as metres at the hit's depth: a second ray, a
    // radius to the right, met at the same depth along the view.
    double co[3], cd[3], o2[3], d2[3];
    mesh::RayAt(view.camera, view.Aspect(), view.width, view.height, view.width * 0.5, view.height * 0.5, co, cd);
    mesh::RayAt(view.camera, view.Aspect(), view.width, view.height, lx + _weightBrush.radius, ly, o2, d2);
    const double along = d2[0] * cd[0] + d2[1] * cd[1] + d2[2] * cd[2];
    if (!(std::fabs(along) > 1e-9)) return false;
    const double t2 = ((hit[0] - o2[0]) * cd[0] + (hit[1] - o2[1]) * cd[1] + (hit[2] - o2[2]) * cd[2]) / along;
    const double rx = o2[0] + t2 * d2[0] - hit[0], ry = o2[1] + t2 * d2[1] - hit[1], rz = o2[2] + t2 * d2[2] - hit[2];
    mesh::WeightDab dab;
    dab.radius = std::sqrt(rx * rx + ry * ry + rz * rz);
    dab.mode = _weightBrush.mode;
    dab.strength = _weightBrush.strength;
    dab.value = _weightBrush.value;
    dab.joint = stroke->joint;
    std::copy(hit, hit + 3, dab.centre);
    std::vector<int32_t> changed;
    mesh::PaintWeightDab(*stroke->draft, *shape, dab, changed);
    if (stroke->mirrored) {
        // The other side: the twin joint on the mirrored place (the joint
        // itself when it sits on the plane).
        dab.centre[stroke->axis] = -dab.centre[stroke->axis];
        dab.joint = stroke->twin;
        mesh::PaintWeightDab(*stroke->draft, *shape, dab, changed);
    }
    for (int32_t v : changed) if (static_cast<size_t>(v) < stroke->touched.size()) stroke->touched[static_cast<size_t>(v)] = 1;
    stroke->dabs += 1;
    if (!changed.empty()) engine->SetDraft(stroke->draft);
    Repaint();
    return true;
}

void MeshViewElement::MoveWeightStroke(double lx, double ly) {
    WeightStroke* stroke = _weightStroke.get();
    if (!stroke) return;
    // Dabs a quarter of the brush apart along the way the pointer went.
    const double step = std::max(2.0, _weightBrush.radius * 0.25);
    const double dx = lx - stroke->lastX, dy = ly - stroke->lastY;
    const double gap = std::hypot(dx, dy);
    if (gap < step) return;
    const int n = static_cast<int>(gap / step);
    const double fromX = stroke->lastX, fromY = stroke->lastY;
    for (int i = 1; i <= n; ++i) {
        const double k = i * step / gap;
        WeightDabAt(fromX + dx * k, fromY + dy * k);
    }
    stroke->lastX = fromX + dx * (n * step / gap);
    stroke->lastY = fromY + dy * (n * step / gap);
}

void MeshViewElement::EndWeightStroke() {
    std::unique_ptr<WeightStroke> stroke = std::move(_weightStroke);
    mesh::MeshEngine* engine = Engine();
    if (!stroke || !engine) return;
    engine->SetDraft(nullptr);
    const mesh::Rig* rig = stroke->draft->GetRig();
    if (!rig || !stroke->draft->HasWeights()) return;
    // The record: each touched vertex's weights as the draft holds them.
    std::string verts = "[", weights = "[";
    size_t count = 0;
    const auto& w = stroke->draft->Weights();
    for (size_t v = 0; v < stroke->touched.size(); ++v) {
        if (!stroke->touched[v] || v >= w.size()) continue;
        if (count++) verts += ",", weights += ",";
        verts += std::to_string(stroke->draft->Vertices()[v].id);
        weights += "[";
        bool first = true;
        for (int k = 0; k < 4; ++k) {
            if (!(w[v].weight[k] > 0)) continue;
            if (!first) weights += ",";
            first = false;
            weights += "[" + std::to_string(w[v].joint[k]) + "," + Num(w[v].weight[k]) + "]";
        }
        weights += "]";
    }
    if (count == 0) {
        Repaint();
        return;
    }
    std::string op = "{\"op\":\"paintWeights\",\"joint\":" + std::to_string(rig->joints[stroke->joint].id);
    if (stroke->twin != stroke->joint) op += ",\"twin\":" + std::to_string(rig->joints[stroke->twin].id);
    op += ",\"verts\":" + verts + "],\"weights\":" + weights + "]}";
    bool edit = false;
    if (RunOp(op, &edit) && edit) EmitEdit();
    Repaint();
}

void MeshViewElement::DropWeightStroke() {
    std::unique_ptr<WeightStroke> stroke = std::move(_weightStroke);
    if (!stroke) return;
    if (mesh::MeshEngine* engine = Engine()) engine->SetDraft(nullptr);
    if (_drag == Drag::WeightStroke) _drag = Drag::None;
    Repaint();
}

} // namespace magerie
