#include "mesh/MeshWear.h"
#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshRig.h"
#include "mesh/bind/SkinBind.h"
#include <algorithm>
#include <cmath>
#include <map>

namespace magerie::mesh {

namespace {

std::string NameList(const Rig& rig, const std::vector<uint32_t>& joints) {
    std::string s = "[";
    for (size_t i = 0; i < joints.size(); ++i) {
        const uint32_t j = joints[i];
        s += (i ? "," : "") + json::Quote(j < rig.joints.size() ? rig.joints[j].name : std::string());
    }
    return s + "]";
}

// The rig without its clips: what a wearer keeps when the wire is cut.
std::shared_ptr<const Rig> WithoutClips(const Rig& rig) {
    auto copy = std::make_shared<Rig>(rig);
    copy->clips.clear();
    return copy;
}

} // namespace

bool RunWear(const MeshData& mesh, std::shared_ptr<const Rig> rig, const std::string& from, OpOutcome& out, std::string& error) {
    out.op = rig ? "wear" : "unwear";
    const Rig* old = mesh.GetRig();
    if (!rig) {
        // Cut: nothing to do for a mesh that wears nothing.
        if (mesh.WornFrom().empty()) {
            out.factsJson = "\"changed\":false";
            return true;
        }
        auto m = std::make_shared<MeshData>(mesh);
        m->SetWornFrom("");
        m->SetRig(old ? WithoutClips(*old) : nullptr);
        m->SetBuiltRig(nullptr);
        out.edit = true;
        out.geometry = true;
        out.label = "Unwire skeleton";
        out.replacement = std::move(m);
        out.inverse.kind = InverseRecord::Kind::WholeMesh;
        out.factsJson = "\"changed\":true";
        return true;
    }
    if (from.empty()) {
        error = "wear: from is the Skeleton node's id";
        return false;
    }
    const bool sameRig = mesh.SharedRig() == rig || (rig->joints.empty() && !old);
    if (sameRig && mesh.WornFrom() == from) {
        out.factsJson = "\"changed\":false";
        return true;
    }
    // A second wear of this skeleton matches joints by id (a rename keeps
    // its weights); a first wear by name (an imported body's own rig).
    const bool byId = mesh.WornFrom() == from;
    auto m = std::make_shared<MeshData>(mesh);
    std::string lost = "[";
    size_t lostCount = 0;
    if (old && mesh.HasWeights()) {
        const size_t n = old->joints.size();
        std::vector<int32_t> own(n, -1), heir(n, -1);
        for (size_t i = 0; i < n; ++i) {
            own[i] = byId ? rig->IndexOfJoint(old->joints[i].id) : rig->JointIndex(old->joints[i].name);
        }
        for (size_t i = 0; i < n; ++i) {
            heir[i] = own[i];
            for (int32_t p = old->joints[i].parent; heir[i] == -1 && p != -1; p = old->joints[static_cast<size_t>(p)].parent) heir[i] = own[static_cast<size_t>(p)];
        }
        // How many vertices each gone joint had weight on.
        std::vector<uint32_t> count(n, 0);
        const auto& weights = mesh.Weights();
        for (size_t v = 0; v < weights.size(); ++v) {
            std::vector<std::pair<uint16_t, double>> pairs;
            bool changed = false;
            for (int k = 0; k < 4; ++k) {
                const VertexWeights& w = weights[v];
                if (!(w.weight[k] > 0) || w.joint[k] >= n) continue;
                if (own[w.joint[k]] == -1) ++count[w.joint[k]];
                const int32_t to = heir[w.joint[k]];
                changed = changed || to != static_cast<int32_t>(w.joint[k]);
                if (to != -1) pairs.emplace_back(static_cast<uint16_t>(to), w.weight[k]);
            }
            if (changed) m->SetWeights(static_cast<int32_t>(v), NormalisedWeights(std::move(pairs)));
        }
        for (size_t i = 0; i < n; ++i) {
            if (count[i] == 0) continue;
            const int32_t to = heir[i];
            lost += std::string(lostCount++ ? "," : "") + "{\"joint\":" + json::Quote(old->joints[i].name) +
                    ",\"vertices\":" + std::to_string(count[i]) +
                    ",\"to\":" + json::Quote(to == -1 ? std::string() : rig->joints[static_cast<size_t>(to)].name) + "}";
        }
    }
    lost += "]";
    // A first wear puts the skeleton's clips in place of the body's own:
    // those the skeleton has no clip of the same name for are named.
    std::string dropped = "[";
    if (!byId && old) {
        size_t k = 0;
        for (const auto& clip : old->clips) {
            if (rig->FindClip(clip->name)) continue;
            dropped += std::string(k++ ? "," : "") + json::Quote(clip->name);
        }
    }
    dropped += "]";
    // The joints its build made stay beside the worn ones, for the fit.
    if (mesh.WornFrom().empty()) m->SetBuiltRig(mesh.SharedRig());
    m->SetRig(rig->joints.empty() ? nullptr : rig);
    m->SetWornFrom(from);
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Wear skeleton";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    out.factsJson = std::string("\"changed\":true,\"byName\":") + (byId ? "false" : "true") + ",\"lost\":" + lost + ",\"droppedClips\":" + dropped;
    return true;
}

bool RunAdoptRig(const MeshData& mesh, std::shared_ptr<const Rig> rig, OpOutcome& out, std::string& error) {
    out.op = "adoptRig";
    if (!rig || rig->joints.empty()) {
        error = "adoptRig: the source has no joints";
        return false;
    }
    if (const Rig* own = mesh.GetRig(); own && !own->joints.empty()) {
        error = "adoptRig: this skeleton has joints already";
        return false;
    }
    auto m = std::make_shared<MeshData>(mesh);
    m->SetRig(std::move(rig));
    m->SetWornFrom("");
    m->SetBuiltRig(nullptr);
    out.edit = true;
    out.geometry = true;
    out.label = "Take the body's skeleton";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

bool RunFitRig(const MeshData& mesh, const Rig& body, OpOutcome& out, size_t& moved, std::string& error) {
    out.op = "fitRig";
    moved = 0;
    const Rig* own = mesh.GetRig();
    if (!own || own->joints.empty()) {
        error = "fitRig: this skeleton has no joints";
        return false;
    }
    auto rig = std::make_shared<Rig>(*own);
    // How far each joint moved: a joint the body does not name moves as its
    // parent did (a parent comes before its children).
    std::vector<float> shift(rig->joints.size() * 3, 0.0f);
    // Whether a fit reference changed with no joint moving (the first fit
    // after the skeleton took the body's joints): kept, with no move.
    bool referenced = false;
    for (size_t i = 0; i < rig->joints.size(); ++i) {
        Joint& j = rig->joints[i];
        float to[3] = {j.at[0], j.at[1], j.at[2]};
        bool turned = false;
        const int32_t b = body.JointIndex(j.name);
        if (b >= 0) {
            const Joint& from = body.joints[static_cast<size_t>(b)];
            // The hand's move and turn since the last fit, kept on the
            // body's place and orient.
            float want[4] = {from.orient[0], from.orient[1], from.orient[2], from.orient[3]};
            for (int k = 0; k < 3; ++k) to[k] = from.at[k] + (j.fitted ? j.at[k] - j.fitAt[k] : 0.0f);
            if (j.fitted) {
                // turn = orient * conj(fitOrient); want = turn * body's orient.
                const float* a = j.orient;
                const float c[4] = {-j.fitOrient[0], -j.fitOrient[1], -j.fitOrient[2], j.fitOrient[3]};
                const float t[4] = {a[3] * c[0] + a[0] * c[3] + a[1] * c[2] - a[2] * c[1], a[3] * c[1] - a[0] * c[2] + a[1] * c[3] + a[2] * c[0],
                                    a[3] * c[2] + a[0] * c[1] - a[1] * c[0] + a[2] * c[3], a[3] * c[3] - a[0] * c[0] - a[1] * c[1] - a[2] * c[2]};
                const float* o = from.orient;
                const float w[4] = {t[3] * o[0] + t[0] * o[3] + t[1] * o[2] - t[2] * o[1], t[3] * o[1] - t[0] * o[2] + t[1] * o[3] + t[2] * o[0],
                                    t[3] * o[2] + t[0] * o[1] - t[1] * o[0] + t[2] * o[3], t[3] * o[3] - t[0] * o[0] - t[1] * o[1] - t[2] * o[2]};
                const float n = std::sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2] + w[3] * w[3]);
                if (n > 1e-6f && std::isfinite(n)) for (int k = 0; k < 4; ++k) want[k] = w[k] / n;
            }
            for (int k = 0; k < 4; ++k) turned = turned || std::fabs(want[k] - j.orient[k]) > 1e-6f;
            if (turned) std::copy(want, want + 4, j.orient);
            bool same = j.fitted;
            for (int k = 0; k < 3; ++k) same = same && j.fitAt[k] == from.at[k];
            for (int k = 0; k < 4; ++k) same = same && j.fitOrient[k] == from.orient[k];
            if (!same) {
                j.fitted = true;
                std::copy(from.at, from.at + 3, j.fitAt);
                std::copy(from.orient, from.orient + 4, j.fitOrient);
                referenced = true;
            }
        } else if (j.parent >= 0) {
            for (int k = 0; k < 3; ++k) to[k] += shift[static_cast<size_t>(j.parent) * 3 + k];
        }
        bool shifted = false;
        for (int k = 0; k < 3; ++k) {
            shift[i * 3 + k] = to[k] - j.at[k];
            shifted = shifted || std::fabs(shift[i * 3 + k]) > 1e-7f;
            j.at[k] = to[k];
        }
        if (shifted || turned) ++moved;
    }
    // A bend joint the body has and the skeleton lacks (a skeleton taken
    // from a body built before it had one) joins it, so the body's crease
    // keeps its joint when it wears the skeleton.
    const size_t had = rig->joints.size();
    for (const Joint& from : body.joints) {
        if (!from.bend || from.twistFrom == 0 || rig->JointIndex(from.name) >= 0 || from.parent < 0) continue;
        const int32_t driver = body.IndexOfJoint(from.twistFrom);
        const int32_t p = rig->JointIndex(body.joints[static_cast<size_t>(from.parent)].name);
        const int32_t d = driver >= 0 ? rig->JointIndex(body.joints[static_cast<size_t>(driver)].name) : -1;
        if (p < 0 || d < 0) continue;
        Joint j;
        j.name = from.name;
        j.parent = p;
        std::copy(from.at, from.at + 3, j.at);
        std::copy(from.orient, from.orient + 4, j.orient);
        j.rotateOrder = from.rotateOrder;
        j.twistShare = from.twistShare;
        j.bend = true;
        j.fitted = true;
        std::copy(from.at, from.at + 3, j.fitAt);
        std::copy(from.orient, from.orient + 4, j.fitOrient);
        rig->joints.push_back(j);
        rig->AssignMissingIds();
        rig->joints.back().twistFrom = rig->joints[static_cast<size_t>(d)].id;
        ++moved;
    }
    out.label = rig->joints.size() > had ? "Fit the skeleton to the body, its bend joints added" : "Fit the skeleton to the body";
    if (moved == 0 && !referenced) return true;
    auto m = std::make_shared<MeshData>(mesh);
    m->SetRig(std::move(rig));
    out.edit = true;
    out.geometry = true;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

bool RunBindOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* rig = mesh.GetRig();
    if (!rig || rig->joints.empty()) {
        error = "bind: the mesh has no skeleton; wire it into a Skeleton node's Mesh input first";
        return false;
    }
    bind::BindOptions options;
    const std::string method = op.StringOr("method", "geodesic");
    if (method == "heat") options.method = bind::Method::Heat;
    else if (method != "geodesic") {
        error = "bind: method is \"geodesic\" or \"heat\"";
        return false;
    }
    if (const json::Value* res = op.Find("resolution")) {
        if (res->IsString() && res->AsString() == "auto") options.resolution = 0;
        else if (res->IsNumber() && res->AsNumber() >= 16 && res->AsNumber() <= 512) options.resolution = static_cast<uint32_t>(res->AsNumber());
        else {
            error = "bind: resolution is 16 to 512, or \"auto\"";
            return false;
        }
    }
    const auto& verts = mesh.Vertices();
    bind::Mesh surface;
    surface.positions.reserve(verts.size() * 3);
    for (const Vertex& v : verts) for (int k = 0; k < 3; ++k) surface.positions.push_back(v.co[k]);
    std::vector<uint32_t> corners;
    for (size_t f = 0; f < mesh.Faces().size(); ++f) {
        const std::vector<int32_t> vs = mesh.FaceVertices(static_cast<int32_t>(f));
        corners.clear();
        FaceTriangles(mesh, static_cast<int32_t>(f), corners);
        for (uint32_t c : corners) surface.triangles.push_back(static_cast<uint32_t>(vs[c]));
    }
    if (surface.triangles.empty()) {
        error = "bind: the mesh has no faces to bind";
        return false;
    }
    bind::Skeleton skeleton;
    for (const Joint& j : rig->joints) {
        for (float c : j.at) skeleton.at.push_back(c);
        skeleton.parent.push_back(j.parent);
    }
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, "vertices", ids, present)) {
        error = "bind: vertices is an array of vertex ids";
        return false;
    }
    if (present) {
        options.vertices.assign(verts.size(), 0);
        for (uint32_t id : ids) {
            const int32_t i = mesh.IndexOfVertex(id);
            if (i < 0) {
                error = "bind: no vertex " + std::to_string(id);
                return false;
            }
            options.vertices[static_cast<size_t>(i)] = 1;
        }
        if (mesh.HasWeights()) {
            options.previous.joint.resize(verts.size() * 4);
            options.previous.weight.resize(verts.size() * 4);
            for (size_t v = 0; v < verts.size(); ++v) {
                for (int k = 0; k < 4; ++k) {
                    options.previous.joint[v * 4 + k] = mesh.Weights()[v].joint[k];
                    options.previous.weight[v * 4 + k] = mesh.Weights()[v].weight[k];
                }
            }
        }
    }
    bind::BindResult result = bind::Bind(surface, skeleton, options);
    if (!result.ok) {
        error = "bind: " + result.error;
        return false;
    }
    auto m = std::make_shared<MeshData>(mesh);
    for (size_t v = 0; v < verts.size(); ++v) {
        VertexWeights w;
        for (int k = 0; k < 4; ++k) {
            w.joint[k] = result.weights.joint[v * 4 + k];
            w.weight[k] = result.weights.weight[v * 4 + k];
        }
        m->SetWeights(static_cast<int32_t>(v), w);
    }
    const bind::Report& r = result.report;
    std::string unweighted = "[";
    for (size_t i = 0; i < r.unweighted.size() && i < 100; ++i) unweighted += (i ? "," : "") + std::to_string(verts[r.unweighted[i]].id);
    unweighted += "]";
    std::string notices = "[";
    for (size_t i = 0; i < r.notices.size(); ++i) notices += (i ? "," : "") + json::Quote(r.notices[i]);
    notices += "]";
    const uint32_t bound = present ? static_cast<uint32_t>(ids.size()) : static_cast<uint32_t>(verts.size());
    out.op = "bind";
    out.edit = true;
    out.geometry = true;
    out.label = present ? "Bind " + std::to_string(bound) + (bound == 1 ? " vertex" : " vertices") : "Bind skin";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    out.factsJson = "\"bind\":{\"method\":" + json::Quote(method) +
                    ",\"vertices\":" + std::to_string(bound) +
                    ",\"joints\":" + std::to_string(rig->joints.size()) +
                    ",\"unweighted\":" + std::to_string(r.unweighted.size()) +
                    ",\"unweightedVertices\":" + unweighted +
                    ",\"noSkin\":" + NameList(*rig, r.jointsWithNoVertices) +
                    ",\"outside\":" + NameList(*rig, r.jointsOutside) +
                    ",\"fellBack\":" + std::to_string(r.fellBack.size()) +
                    ",\"resolution\":" + std::to_string(r.resolution) +
                    ",\"milliseconds\":" + std::to_string(static_cast<int64_t>(std::lround(r.milliseconds))) +
                    ",\"notices\":" + notices + "}";
    return true;
}

} // namespace magerie::mesh
