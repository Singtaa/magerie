#include "mesh/MeshWeightPaint.h"
#include "json/Json.h"
#include "mesh/MeshRig.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace magerie::mesh {

float JointShare(const MeshData& mesh, int32_t vert, uint16_t joint) {
    if (!mesh.HasWeights() || vert < 0 || static_cast<size_t>(vert) >= mesh.Weights().size()) return 0;
    const VertexWeights& w = mesh.Weights()[static_cast<size_t>(vert)];
    for (int k = 0; k < 4; ++k) if (w.weight[k] > 0 && w.joint[k] == joint) return w.weight[k];
    return 0;
}

void SetJointShare(MeshData& mesh, int32_t vert, uint16_t joint, int32_t parent, float share) {
    const double s = std::clamp(static_cast<double>(share), 0.0, 1.0);
    std::vector<std::pair<uint16_t, double>> others;
    double rest = 0;
    if (mesh.HasWeights() && static_cast<size_t>(vert) < mesh.Weights().size()) {
        const VertexWeights& w = mesh.Weights()[static_cast<size_t>(vert)];
        for (int k = 0; k < 4; ++k) {
            if (!(w.weight[k] > 0) || w.joint[k] == joint) continue;
            others.emplace_back(w.joint[k], w.weight[k]);
            rest += w.weight[k];
        }
    }
    std::vector<std::pair<uint16_t, double>> pairs;
    if (s > 0) pairs.emplace_back(joint, s);
    if (rest > 0) {
        // The others keep their proportions, filling what the joint leaves.
        for (const auto& [j, w] : others) pairs.emplace_back(j, w / rest * (1.0 - s));
    } else if (s < 1 && parent >= 0 && parent != joint) {
        pairs.emplace_back(static_cast<uint16_t>(parent), 1.0 - s);
    }
    if (pairs.empty() && !mesh.HasWeights()) return;
    // A fifth joint: the four heaviest stay (NormalisedWeights), summing to 1.
    mesh.SetWeights(vert, NormalisedWeights(std::move(pairs)));
}

namespace {

int32_t ParentOf(const Rig& rig, uint16_t joint) {
    return joint < rig.joints.size() ? rig.joints[joint].parent : -1;
}

// The soft rim: full at the centre, none at the radius.
double Falloff(double d, double r) {
    if (d >= r) return 0;
    const double t = d / r;
    const double u = 1 - t * t;
    return u * u;
}

} // namespace

void PaintWeightDab(MeshData& mesh, const MeshData& shape, const WeightDab& dab, std::vector<int32_t>& changed) {
    const Rig* rig = mesh.GetRig();
    if (!rig || dab.joint >= rig->joints.size() || !(dab.radius > 0)) return;
    const int32_t parent = ParentOf(*rig, dab.joint);
    const double r2 = dab.radius * dab.radius;
    const auto& verts = shape.Vertices();
    const size_t n = std::min(verts.size(), mesh.Vertices().size());
    // Gather first, so Smooth reads the shares as they were before this dab.
    std::vector<std::pair<int32_t, double>> hit;
    for (size_t i = 0; i < n; ++i) {
        if (mesh.Vertices()[i].flags & kUntouchable) continue;
        const double dx = verts[i].co[0] - dab.centre[0], dy = verts[i].co[1] - dab.centre[1], dz = verts[i].co[2] - dab.centre[2];
        const double d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r2) continue;
        const double f = Falloff(std::sqrt(d2), dab.radius) * std::clamp(static_cast<double>(dab.strength), 0.0, 1.0);
        if (f > 0) hit.emplace_back(static_cast<int32_t>(i), f);
    }
    std::vector<float> target(hit.size());
    for (size_t h = 0; h < hit.size(); ++h) {
        const auto [v, f] = hit[h];
        const double s = JointShare(mesh, v, dab.joint);
        double t = s;
        switch (dab.mode) {
            case WeightBrush::Add: t = s + f * (1 - s); break;
            case WeightBrush::Subtract: t = s * (1 - f); break;
            case WeightBrush::Replace: t = s + f * (std::clamp(static_cast<double>(dab.value), 0.0, 1.0) - s); break;
            case WeightBrush::Smooth: {
                double sum = 0;
                int count = 0;
                for (int32_t e : mesh.VertexEdges(v)) {
                    const Edge& edge = mesh.Edges()[static_cast<size_t>(e)];
                    const int32_t other = edge.v[0] == v ? edge.v[1] : edge.v[0];
                    if (other < 0) continue;
                    sum += JointShare(mesh, other, dab.joint);
                    ++count;
                }
                if (count > 0) t = s + f * (sum / count - s);
                break;
            }
        }
        target[h] = static_cast<float>(t);
    }
    for (size_t h = 0; h < hit.size(); ++h) {
        const int32_t v = hit[h].first;
        if (std::fabs(target[h] - JointShare(mesh, v, dab.joint)) < 1e-6f) continue;
        SetJointShare(mesh, v, dab.joint, parent, target[h]);
        changed.push_back(v);
    }
}

bool RunPaintWeights(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* rig = mesh.GetRig();
    if (!rig || rig->joints.empty()) {
        error = "paintWeights: the mesh has no skeleton to paint";
        return false;
    }
    const json::Value* jointValue = op.Find("joint");
    int32_t joint = -1;
    if (jointValue && jointValue->IsString()) joint = rig->JointIndex(jointValue->AsString());
    else if (jointValue && jointValue->IsNumber() && jointValue->AsNumber() >= 0 && jointValue->AsNumber() <= 4294967295.0)
        joint = rig->IndexOfJoint(static_cast<uint32_t>(jointValue->AsNumber()));
    if (joint < 0) {
        error = "paintWeights: joint is one of the skeleton's joints, by id or name";
        return false;
    }
    const json::Value* vertsValue = op.Find("verts");
    if (!vertsValue || !vertsValue->IsArray() || vertsValue->AsArray().empty()) {
        error = "paintWeights: verts is the ids of the vertices to paint";
        return false;
    }
    const auto& ids = vertsValue->AsArray();
    // A stroke's record: each vertex's weights whole, as the stroke left them.
    const json::Value* lists = op.Find("weights");
    int32_t twin = -1;
    if (const json::Value* t = op.Find("twin")) {
        twin = t->IsNumber() && t->AsNumber() >= 0 && t->AsNumber() <= 4294967295.0 ? rig->IndexOfJoint(static_cast<uint32_t>(t->AsNumber())) : -1;
        if (twin < 0) {
            error = "paintWeights: twin is one of the skeleton's joints, by id";
            return false;
        }
    }
    const json::Value* values = op.Find("values");
    if (lists && values) {
        error = "paintWeights: values or weights, not both";
        return false;
    }
    if (lists && (!lists->IsArray() || lists->AsArray().size() != ids.size())) {
        error = "paintWeights: weights is a list [[joint index, weight], ..] for each of the " + std::to_string(ids.size()) + " vertices";
        return false;
    }
    const bool each = values && values->IsArray();
    if (!lists && (!values || (each ? values->AsArray().size() != ids.size() : !values->IsNumber()))) {
        error = "paintWeights: values is one share (0 to 1) for all, or one for each of the " + std::to_string(ids.size()) + " vertices";
        return false;
    }
    auto m = std::make_shared<MeshData>(mesh);
    const int32_t parent = ParentOf(*rig, static_cast<uint16_t>(joint));
    for (size_t i = 0; i < ids.size(); ++i) {
        const json::Value& id = ids[i];
        const int32_t v = id.IsNumber() && id.AsNumber() >= 0 ? mesh.IndexOfVertex(static_cast<uint32_t>(id.AsNumber())) : -1;
        if (v < 0) {
            error = "paintWeights: verts[" + std::to_string(i) + "] is not a vertex of the mesh";
            return false;
        }
        if (mesh.Vertices()[static_cast<size_t>(v)].flags & kUntouchable) {
            error = "paintWeights: vertex " + std::to_string(mesh.Vertices()[static_cast<size_t>(v)].id) + " is in a hidden or locked submesh";
            return false;
        }
        if (lists) {
            std::vector<std::pair<uint16_t, double>> pairs;
            const json::Value& list = lists->AsArray()[i];
            bool ok = list.IsArray();
            if (ok) for (const json::Value& pair : list.AsArray()) {
                ok = pair.IsArray() && pair.AsArray().size() == 2 && pair.AsArray()[0].IsNumber() && pair.AsArray()[1].IsNumber();
                const double j = ok ? pair.AsArray()[0].AsNumber() : -1, w = ok ? pair.AsArray()[1].AsNumber() : -1;
                ok = ok && j >= 0 && j < static_cast<double>(rig->joints.size()) && j == std::floor(j) && std::isfinite(w) && w >= 0;
                if (!ok) break;
                if (w > 0) pairs.emplace_back(static_cast<uint16_t>(j), w);
            }
            if (!ok || pairs.empty()) {
                error = "paintWeights: weights[" + std::to_string(i) + "] is [[joint index, weight], ..] with a weight above 0";
                return false;
            }
            m->SetWeights(v, NormalisedWeights(std::move(pairs)));
            continue;
        }
        const json::Value& x = each ? values->AsArray()[i] : *values;
        if (!x.IsNumber() || !std::isfinite(x.AsNumber()) || x.AsNumber() < 0 || x.AsNumber() > 1) {
            error = "paintWeights: values[" + std::to_string(i) + "] is not a share from 0 to 1";
            return false;
        }
        SetJointShare(*m, v, static_cast<uint16_t>(joint), parent, static_cast<float>(x.AsNumber()));
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    std::string who = rig->joints[static_cast<size_t>(joint)].name;
    if (twin >= 0 && twin != joint) who += " and " + rig->joints[static_cast<size_t>(twin)].name;
    out.label = "Paint weights: " + who + ", " + std::to_string(ids.size()) +
                (ids.size() == 1 ? " vertex" : " vertices");
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace magerie::mesh
