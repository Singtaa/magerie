#include "mesh/MeshBuild.h"

#include "mesh/MeshRig.h"

#include "json/Json.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <utility>

namespace magerie::mesh {

namespace {

using P3 = std::array<double, 3>;

// What one call may add: far above any real asset, far below what would
// stall the app.
constexpr size_t kMaxPoints = 1000000;

bool Point(const json::Value& v, size_t n, double* out) {
    if (!v.IsArray() || v.AsArray().size() != n) return false;
    for (size_t i = 0; i < n; ++i) {
        const json::Value& c = v.AsArray()[i];
        if (!c.IsNumber() || !std::isfinite(c.AsNumber())) return false;
        out[i] = c.AsNumber();
    }
    return true;
}

bool WholeNumber(const json::Value& v, double lo, double hi, double& out) {
    if (!v.IsNumber()) return false;
    out = v.AsNumber();
    return out >= lo && out <= hi && std::floor(out) == out;
}

bool Flag(const json::Value& op, const char* name, const char* key, bool& value, std::string& error) {
    const json::Value* v = op.Find(key);
    if (!v) return true;
    if (!v->IsBool()) {
        error = std::string(name) + ": " + key + " is true or false";
        return false;
    }
    value = v->AsBool();
    return true;
}

// What the op made is what the mesh gained: the elements past the old ends.
void Finish(std::shared_ptr<MeshData> m, size_t firstVert, size_t firstEdge, size_t firstFace, const std::string& label, OpOutcome& out) {
    for (size_t i = firstVert; i < m->Vertices().size(); ++i) out.made.verts.push_back(m->Vertices()[i].id);
    for (size_t i = firstEdge; i < m->Edges().size(); ++i) out.made.edges.push_back(m->Edges()[i].id);
    for (size_t i = firstFace; i < m->Faces().size(); ++i) out.made.faces.push_back(m->Faces()[i].id);
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = label;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
}

std::string Count(size_t n, const char* one, const char* many) {
    return std::to_string(n) + " " + (n == 1 ? one : many);
}

// One vertex's weights: [[joint, weight], ..], any number of pairs (the
// heaviest four are kept, scaled to sum 1).
// With a skeleton a joint is one of its names or an index inside it.
bool WeightList(const json::Value& v, const Rig* rig, VertexWeights& out) {
    if (!v.IsArray() || v.AsArray().empty()) return false;
    if (rig && rig->joints.empty()) rig = nullptr;
    std::vector<std::pair<uint16_t, double>> pairs;
    for (const json::Value& p : v.AsArray()) {
        if (!p.IsArray() || p.AsArray().size() != 2) return false;
        const json::Value& j = p.AsArray()[0];
        const json::Value& w = p.AsArray()[1];
        double joint = -1;
        if (j.IsString()) joint = rig ? rig->JointIndex(j.AsString()) : -1;
        else if (j.IsNumber()) joint = j.AsNumber();
        if (!(joint >= 0) || joint > 65535 || std::floor(joint) != joint || (rig && joint >= static_cast<double>(rig->joints.size()))) return false;
        if (!w.IsNumber() || !std::isfinite(w.AsNumber()) || w.AsNumber() < 0) return false;
        pairs.emplace_back(static_cast<uint16_t>(joint), w.AsNumber());
    }
    out = NormalisedWeights(std::move(pairs));
    return out.weight[0] > 0;
}

const char* const kWeightShape = "is [[joint, weight], ..]: a joint is a whole number from 0 or, once the mesh has a skeleton, one of its joints by name or index; weights 0 or more with one above 0";

// "weights" and "attributes" for `count` groups of vertices (a vertex each
// for build, a ring each for loft). A group's entry is one value for all its
// vertices or, when `each` is above 1, one a vertex; null leaves the group
// as it is. `group(g)` answers the group's vertex indices.
template <typename GroupOf>
bool ApplyLayers(const json::Value& op, const char* name, const char* groupWord, size_t count, size_t each, GroupOf group, MeshData& m, std::string& error) {
    if (const json::Value* weights = op.Find("weights")) {
        if (!weights->IsArray() || weights->AsArray().size() != count) {
            error = std::string(name) + ": weights is an array with an entry for each " + groupWord + " (" + std::to_string(count) + ")";
            return false;
        }
        for (size_t g = 0; g < count; ++g) {
            const json::Value& entry = weights->AsArray()[g];
            if (entry.IsNull()) continue;
            const std::string which = std::string(name) + ": weights[" + std::to_string(g) + "]";
            const std::vector<int32_t> verts = group(g);
            // One list for the group, or a list a vertex: told apart by what the first pair holds.
            const bool perVertex = each > 1 && entry.IsArray() && !entry.AsArray().empty() && entry.AsArray()[0].IsArray() &&
                                   !entry.AsArray()[0].AsArray().empty() && entry.AsArray()[0].AsArray()[0].IsArray();
            if (perVertex) {
                if (entry.AsArray().size() != verts.size()) {
                    error = which + " needs a list for each of the " + groupWord + "'s " + std::to_string(verts.size()) + " points, or one list for all";
                    return false;
                }
                for (size_t i = 0; i < verts.size(); ++i) {
                    VertexWeights w;
                    if (!WeightList(entry.AsArray()[i], m.GetRig(), w)) {
                        error = which + "[" + std::to_string(i) + "] " + kWeightShape;
                        return false;
                    }
                    m.SetWeights(verts[i], w);
                }
            } else {
                VertexWeights w;
                if (!WeightList(entry, m.GetRig(), w)) {
                    error = which + " " + kWeightShape;
                    return false;
                }
                for (int32_t v : verts) m.SetWeights(v, w);
            }
        }
    }
    if (const json::Value* attributes = op.Find("attributes")) {
        if (!attributes->IsObject()) {
            error = std::string(name) + ": attributes is { name: [a number for each " + groupWord + "] }";
            return false;
        }
        for (const auto& [layer, values] : attributes->AsObject()) {
            const std::string which = std::string(name) + ": attributes." + layer;
            if (!IsLayerName(layer)) {
                error = std::string(name) + ": an attribute's name is 1 to 64 of A-Z a-z 0-9 _ - .";
                return false;
            }
            if (!values.IsArray() || values.AsArray().size() != count) {
                error = which + " is an array with an entry for each " + groupWord + " (" + std::to_string(count) + ")";
                return false;
            }
            for (size_t g = 0; g < count; ++g) {
                const json::Value& entry = values.AsArray()[g];
                if (entry.IsNull()) continue;
                const std::vector<int32_t> verts = group(g);
                if (entry.IsNumber() && std::isfinite(entry.AsNumber())) {
                    for (int32_t v : verts) m.SetFloat(layer, v, static_cast<float>(entry.AsNumber()));
                    continue;
                }
                if (each <= 1 || !entry.IsArray() || entry.AsArray().size() != verts.size()) {
                    error = which + "[" + std::to_string(g) + "] is a number" + (each > 1 ? ", or one for each of the " + std::string(groupWord) + "'s points" : "");
                    return false;
                }
                for (size_t i = 0; i < verts.size(); ++i) {
                    const json::Value& x = entry.AsArray()[i];
                    if (!x.IsNumber() || !std::isfinite(x.AsNumber())) {
                        error = which + "[" + std::to_string(g) + "][" + std::to_string(i) + "] is not a number";
                        return false;
                    }
                    m.SetFloat(layer, verts[i], static_cast<float>(x.AsNumber()));
                }
            }
        }
    }
    return true;
}

// Vertex ids in the order given (an op's values run beside them).
bool VertsInOrder(const json::Value& op, const char* name, const MeshData& mesh, std::vector<int32_t>& out, std::string& error) {
    const json::Value* verts = op.Find("verts");
    if (!verts || !verts->IsArray() || verts->AsArray().empty()) {
        error = std::string(name) + ": verts is the ids of the vertices to set";
        return false;
    }
    for (const json::Value& v : verts->AsArray()) {
        double id;
        const int32_t at = WholeNumber(v, 1, 4294967295.0, id) ? mesh.IndexOfVertex(static_cast<uint32_t>(id)) : kNone;
        if (at == kNone) {
            error = std::string(name) + ": verts names a vertex this mesh does not have";
            return false;
        }
        out.push_back(at);
    }
    return true;
}

// { op: "weights", verts, weights }: the named vertices' joints. weights is
// one list for all of them, or a list each.
// { op: "attribute", name, verts, values }: a named number on the named
// vertices. values is one number for all, or a number each.
bool RunSetLayer(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const bool isWeights = op.StringOr("op", "") == "weights";
    const char* name = isWeights ? "weights" : "attribute";
    std::vector<int32_t> verts;
    if (!VertsInOrder(op, name, mesh, verts, error)) return false;
    auto m = std::make_shared<MeshData>(mesh);
    if (isWeights) {
        const json::Value* weights = op.Find("weights");
        const bool each = weights && weights->IsArray() && !weights->AsArray().empty() && weights->AsArray()[0].IsArray() &&
                          !weights->AsArray()[0].AsArray().empty() && weights->AsArray()[0].AsArray()[0].IsArray();
        if (each && weights->AsArray().size() != verts.size()) {
            error = "weights: weights needs a list for each of the " + std::to_string(verts.size()) + " vertices, or one list for all";
            return false;
        }
        for (size_t i = 0; i < verts.size(); ++i) {
            VertexWeights w;
            if (!weights || !WeightList(each ? weights->AsArray()[i] : *weights, mesh.GetRig(), w)) {
                error = std::string("weights: weights") + (each ? "[" + std::to_string(i) + "] " : " ") + kWeightShape;
                return false;
            }
            m->SetWeights(verts[i], w);
        }
        out.label = "Set the weights of " + Count(verts.size(), "vertex", "vertices");
    } else {
        const std::string layer = op.StringOr("name", "");
        if (!IsLayerName(layer)) {
            error = "attribute: name is 1 to 64 of A-Z a-z 0-9 _ - .";
            return false;
        }
        const json::Value* values = op.Find("values");
        const bool each = values && values->IsArray();
        if (!values || (each ? values->AsArray().size() != verts.size() : !values->IsNumber())) {
            error = "attribute: values is one number for all, or a number for each of the " + std::to_string(verts.size()) + " vertices";
            return false;
        }
        for (size_t i = 0; i < verts.size(); ++i) {
            const json::Value& x = each ? values->AsArray()[i] : *values;
            if (!x.IsNumber() || !std::isfinite(x.AsNumber())) {
                error = "attribute: values[" + std::to_string(i) + "] is not a number";
                return false;
            }
            m->SetFloat(layer, verts[i], static_cast<float>(x.AsNumber()));
        }
        out.label = "Set " + layer + " on " + Count(verts.size(), "vertex", "vertices");
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

bool RunBuild(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* vertsValue = op.Find("verts");
    const json::Value* facesValue = op.Find("faces");
    const json::Value* joinValue = op.Find("join");
    const json::Value* uvsValue = op.Find("uvs");
    if (vertsValue && !vertsValue->IsArray()) {
        error = "build: verts is an array of [x, y, z]";
        return false;
    }
    if (!facesValue || !facesValue->IsArray() || facesValue->AsArray().empty()) {
        error = "build: faces is an array of faces, each its corners in order: [[0, 1, 2], ..] counts into verts from 0, then on into join";
        return false;
    }
    if (joinValue && !joinValue->IsArray()) {
        error = "build: join is an array of vertex ids the mesh has";
        return false;
    }
    const size_t nv = vertsValue ? vertsValue->AsArray().size() : 0;
    const size_t nj = joinValue ? joinValue->AsArray().size() : 0;
    const std::vector<json::Value>& faceList = facesValue->AsArray();
    if (nv > kMaxPoints || faceList.size() > kMaxPoints) {
        error = "build: more than 1000000 vertices or faces in one call";
        return false;
    }
    if (uvsValue && (!uvsValue->IsArray() || uvsValue->AsArray().size() != faceList.size())) {
        error = "build: uvs is an array as long as faces, a [u, v] for each corner of each face";
        return false;
    }
    bool smooth = false;
    if (!Flag(op, "build", "smooth", smooth, error)) return false;

    auto m = std::make_shared<MeshData>(mesh);
    const size_t firstVert = m->Vertices().size(), firstEdge = m->Edges().size(), firstFace = m->Faces().size();
    // A corner's number to a vertex index: verts first, then join.
    std::vector<int32_t> indexOf;
    indexOf.reserve(nv + nj);
    for (size_t i = 0; i < nv; ++i) {
        double co[3];
        if (!Point(vertsValue->AsArray()[i], 3, co)) {
            error = "build: verts[" + std::to_string(i) + "] is not [x, y, z]";
            return false;
        }
        indexOf.push_back(m->AddVertex(co[0], co[1], co[2]));
    }
    for (size_t i = 0; i < nj; ++i) {
        double id;
        const int32_t at = WholeNumber(joinValue->AsArray()[i], 1, 4294967295.0, id) ? mesh.IndexOfVertex(static_cast<uint32_t>(id)) : kNone;
        if (at == kNone) {
            error = "build: join[" + std::to_string(i) + "] is not a vertex of this mesh";
            return false;
        }
        indexOf.push_back(at);
    }
    if (indexOf.empty()) {
        error = "build: no vertices: give verts, join, or both";
        return false;
    }
    for (size_t f = 0; f < faceList.size(); ++f) {
        const std::string which = "build: faces[" + std::to_string(f) + "]";
        const json::Value& face = faceList[f];
        if (!face.IsArray() || face.AsArray().size() < 3) {
            error = which + " needs three corners or more";
            return false;
        }
        const size_t n = face.AsArray().size();
        std::vector<int32_t> vs;
        for (const json::Value& c : face.AsArray()) {
            double k;
            if (!WholeNumber(c, 0, static_cast<double>(indexOf.size() - 1), k)) {
                error = which + " has a corner that is not 0 to " + std::to_string(indexOf.size() - 1) + " (verts from 0, then join)";
                return false;
            }
            vs.push_back(indexOf[static_cast<size_t>(k)]);
        }
        std::vector<float> uvs;
        if (uvsValue) {
            const json::Value& faceUVs = uvsValue->AsArray()[f];
            if (!faceUVs.IsArray() || faceUVs.AsArray().size() != n) {
                error = "build: uvs[" + std::to_string(f) + "] needs a [u, v] for each of the face's " + std::to_string(n) + " corners";
                return false;
            }
            for (const json::Value& uv : faceUVs.AsArray()) {
                double c[2];
                if (!Point(uv, 2, c)) {
                    error = "build: uvs[" + std::to_string(f) + "] has a corner that is not [u, v]";
                    return false;
                }
                uvs.push_back(static_cast<float>(c[0]));
                uvs.push_back(static_cast<float>(c[1]));
            }
        }
        if (m->AddFace(vs, smooth ? kSmooth : 0, uvsValue ? uvs.data() : nullptr) == kNone) {
            error = which + " names one vertex twice";
            return false;
        }
    }
    if (!ApplyLayers(op, "build", "vertex", nv, 1, [&](size_t g) { return std::vector<int32_t>{indexOf[g]}; }, *m, error)) return false;
    std::string why;
    if (!m->Validate(&why)) {
        error = "build: the faces do not make a mesh (" + why + ")";
        return false;
    }
    const size_t faces = m->Faces().size() - firstFace;
    Finish(std::move(m), firstVert, firstEdge, firstFace, "Build " + Count(faces, "face", "faces"), out);
    return true;
}

// Newell's normal of a ring of points (length = twice its area).
P3 RingNormal(const std::vector<P3>& ring) {
    P3 n{0, 0, 0};
    for (size_t i = 0; i < ring.size(); ++i) {
        const P3& a = ring[i];
        const P3& b = ring[(i + 1) % ring.size()];
        n[0] += (a[1] - b[1]) * (a[2] + b[2]);
        n[1] += (a[2] - b[2]) * (a[0] + b[0]);
        n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return n;
}

P3 RingMiddle(const std::vector<P3>& ring) {
    P3 c{0, 0, 0};
    for (const P3& p : ring) {
        for (int k = 0; k < 3; ++k) c[static_cast<size_t>(k)] += p[static_cast<size_t>(k)] / static_cast<double>(ring.size());
    }
    return c;
}

bool RunLoft(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* ringsValue = op.Find("rings");
    if (!ringsValue || !ringsValue->IsArray() || ringsValue->AsArray().size() < 2) {
        error = "loft: rings is two or more rings, each [[x, y, z], ..] or the ids of vertices the mesh has";
        return false;
    }
    bool closed = true, flip = false, smooth = false, loop = false, mirror = false;
    if (!Flag(op, "loft", "closed", closed, error) || !Flag(op, "loft", "flip", flip, error) || !Flag(op, "loft", "smooth", smooth, error) ||
        !Flag(op, "loft", "loop", loop, error) || !Flag(op, "loft", "mirror", mirror, error)) {
        return false;
    }
    const std::string caps = op.StringOr("caps", "none");
    if (caps != "none" && caps != "start" && caps != "end" && caps != "both") {
        error = "loft: caps is \"none\", \"start\", \"end\" or \"both\"";
        return false;
    }
    if (caps != "none" && !closed) {
        error = "loft: caps go on closed rings";
        return false;
    }
    if (caps != "none" && loop) {
        error = "loft: a loop has no ends to cap";
        return false;
    }
    // fan: each cap as triangles round a point at its ring's middle, pushed
    // out along the skin by this much (in by a number below 0).
    const json::Value* fanValue = op.Find("fan");
    double fan[2] = {0, 0};
    if (fanValue) {
        if (fanValue->IsNumber()) fan[0] = fan[1] = fanValue->AsNumber();
        else if (!Point(*fanValue, 2, fan)) fan[0] = std::nan("");
        if (!std::isfinite(fan[0]) || !std::isfinite(fan[1])) {
            error = "loft: fan is how far a cap's middle point is pushed out, a number or [start, end] (0 for a flat fan)";
            return false;
        }
        if (caps == "none") {
            error = "loft: fan shapes the caps, so it needs caps";
            return false;
        }
    }
    if (loop && ringsValue->AsArray().size() < 3) {
        error = "loft: a loop needs three rings or more";
        return false;
    }
    double rect[4] = {0, 0, 1, 1};
    if (const json::Value* r = op.Find("rect")) {
        if (!Point(*r, 4, rect) || !(rect[2] > rect[0]) || !(rect[3] > rect[1])) {
            error = "loft: rect is [u0, v0, u1, v1], the part of the picture the skin fills, u1 above u0 and v1 above v0";
            return false;
        }
    }
    const std::vector<json::Value>& ringList = ringsValue->AsArray();
    const size_t count = ringList.size();
    const size_t n = ringList[0].IsArray() ? ringList[0].AsArray().size() : 0;
    const size_t least = closed ? 3 : 2;
    if (n < least) {
        error = std::string("loft: a ring needs ") + (closed ? "three points or more" : "two points or more");
        return false;
    }
    if (count * n > kMaxPoints) {
        error = "loft: more than 1000000 points in one call";
        return false;
    }

    auto m = std::make_shared<MeshData>(mesh);
    const size_t firstVert = m->Vertices().size(), firstEdge = m->Edges().size(), firstFace = m->Faces().size();
    // Each ring as vertex indices and as places.
    std::vector<std::vector<int32_t>> index(count);
    std::vector<std::vector<P3>> place(count);
    for (size_t j = 0; j < count; ++j) {
        const std::string which = "loft: rings[" + std::to_string(j) + "]";
        const json::Value& ring = ringList[j];
        if (!ring.IsArray() || ring.AsArray().size() != n) {
            error = which + " needs " + std::to_string(n) + " points, as many as the first ring";
            return false;
        }
        const bool ids = ring.AsArray()[0].IsNumber();
        for (size_t i = 0; i < n; ++i) {
            const json::Value& p = ring.AsArray()[i];
            if (ids) {
                double id;
                const int32_t at = WholeNumber(p, 1, 4294967295.0, id) ? mesh.IndexOfVertex(static_cast<uint32_t>(id)) : kNone;
                if (at == kNone) {
                    error = which + "[" + std::to_string(i) + "] is not a vertex of this mesh (a ring is all points or all ids)";
                    return false;
                }
                const float* co = mesh.Vertices()[static_cast<size_t>(at)].co;
                index[j].push_back(at);
                place[j].push_back({co[0], co[1], co[2]});
            } else {
                double co[3];
                if (!Point(p, 3, co)) {
                    error = which + "[" + std::to_string(i) + "] is not [x, y, z] (a ring is all points or all ids)";
                    return false;
                }
                index[j].push_back(m->AddVertex(co[0], co[1], co[2]));
                place[j].push_back({co[0], co[1], co[2]});
            }
        }
    }

    // The gaps between rings: a loop has one more, from the last ring back to the first.
    const size_t gaps = loop ? count : count - 1;
    const size_t columns = closed ? n : n - 1;
    // seam: the column u starts at, where the picture's two side edges meet.
    size_t seam = 0;
    if (const json::Value* s = op.Find("seam")) {
        double at;
        if (!WholeNumber(*s, 0, static_cast<double>(columns - 1), at)) {
            error = "loft: seam is the column u starts at, 0 to " + std::to_string(columns - 1) + " (column 0 starts at a ring's first point)";
            return false;
        }
        if (!closed) {
            error = "loft: seam turns u round closed rings; a strip's u starts at its first point";
            return false;
        }
        seam = static_cast<size_t>(at);
    }
    // Quads left out, as holes: [gap, column] each.
    std::vector<uint8_t> skipped(gaps * columns, 0);
    if (const json::Value* skip = op.Find("skip")) {
        const char* shape = "loft: skip is the quads to leave out, each [gap, column]: gap 0 lies between the first two rings, column 0 starts at a ring's first point";
        if (!skip->IsArray()) {
            error = shape;
            return false;
        }
        for (const json::Value& s : skip->AsArray()) {
            double at[2];
            if (!Point(s, 2, at) || at[0] < 0 || at[1] < 0 || std::floor(at[0]) != at[0] || std::floor(at[1]) != at[1]) {
                error = shape;
                return false;
            }
            if (at[0] >= static_cast<double>(gaps) || at[1] >= static_cast<double>(columns)) {
                error = "loft: skip names a quad past the skin's " + std::to_string(gaps) + " by " + std::to_string(columns) + " (gaps by columns)";
                return false;
            }
            skipped[static_cast<size_t>(at[0]) * columns + static_cast<size_t>(at[1])] = 1;
        }
    }

    // Which way round a quad goes. An open strip keeps its rings' order: its
    // front is where they run left to right going up. Closed rings face
    // outward: when a ring's normal points the way the skin travels, its
    // points run left to right for someone outside.
    bool along = true;
    if (closed) {
        double s = 0;
        for (size_t j = 0; j < gaps; ++j) {
            const P3 nrm = RingNormal(place[j]);
            const P3 a = RingMiddle(place[j]), b = RingMiddle(place[(j + 1) % count]);
            s += nrm[0] * (b[0] - a[0]) + nrm[1] * (b[1] - a[1]) + nrm[2] * (b[2] - a[2]);
        }
        along = s >= 0;
    }
    const bool rightward = along != flip;

    // v by length: how far the skin has come at each ring, as the mean over
    // its columns. Rings all in one place fall back to even steps.
    std::vector<double> v(gaps + 1, 0);
    for (size_t j = 1; j <= gaps; ++j) {
        double step = 0;
        for (size_t i = 0; i < n; ++i) {
            const P3& a = place[j - 1][i];
            const P3& b = place[j % count][i];
            step += std::sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]) + (b[2] - a[2]) * (b[2] - a[2]));
        }
        v[j] = v[j - 1] + step / static_cast<double>(n);
    }
    const double total = v[gaps];
    for (size_t j = 0; j <= gaps; ++j) v[j] = total > 0 ? v[j] / total : static_cast<double>(j) / static_cast<double>(gaps);

    const double uSpan = rect[2] - rect[0], vSpan = rect[3] - rect[1];
    // A column's u: left to right as the face is seen from its front, so no
    // face is mirrored in the picture.
    // `edge` is 0 for the column's near side and 1 for its far side, so the
    // column before the seam ends at the picture's edge, not back at its start.
    auto uAt = [&](size_t column, size_t edge) {
        const double t = static_cast<double>((column + columns - seam) % columns + edge) / static_cast<double>(columns);
        return static_cast<float>(rect[0] + (rightward != mirror ? t : 1 - t) * uSpan);
    };
    const uint8_t flags = smooth ? kSmooth : 0;
    for (size_t j = 0; j < gaps; ++j) {
        const float v0 = static_cast<float>(rect[1] + v[j] * vSpan), v1 = static_cast<float>(rect[1] + v[j + 1] * vSpan);
        const size_t up = (j + 1) % count;
        for (size_t i = 0; i < columns; ++i) {
            if (skipped[j * columns + i]) continue;
            const size_t k = (i + 1) % n;
            const float u0 = uAt(i, 0), u1 = uAt(i, 1);
            std::vector<int32_t> vs;
            std::array<float, 8> uv{};
            if (rightward) {
                vs = {index[j][i], index[j][k], index[up][k], index[up][i]};
                uv = {u0, v0, u1, v0, u1, v1, u0, v1};
            } else {
                vs = {index[j][i], index[up][i], index[up][k], index[j][k]};
                uv = {u0, v0, u0, v1, u1, v1, u1, v0};
            }
            if (m->AddFace(vs, flags, uv.data()) == kNone) {
                error = "loft: rings[" + std::to_string(j) + "] and rings[" + std::to_string(up) + "] share a vertex in column " + std::to_string(i) +
                        ", or a ring names one vertex twice";
                return false;
            }
        }
    }
    // A cap is the ring as one face, looking away from the skin. Its corners
    // all sit at the middle of rect: lay it out with uv to give it a place.
    // With fan it is triangles round a new point at the ring's middle, pushed
    // away from the skin; the point takes the mean of its ring's layers.
    std::vector<std::pair<int32_t, size_t>> middles;
    auto cap = [&](size_t j, bool sameWay) {
        std::vector<int32_t> vs = index[j];
        if (!sameWay) std::reverse(vs.begin(), vs.end());
        std::vector<float> uv;
        for (size_t i = 0; i < n; ++i) {
            uv.push_back(static_cast<float>(rect[0] + uSpan / 2));
            uv.push_back(static_cast<float>(rect[1] + vSpan / 2));
        }
        if (!fanValue) return m->AddFace(vs, 0, uv.data()) != kNone;
        const bool end = j != 0;
        P3 at = RingMiddle(place[j]);
        const P3 normal = RingNormal(place[j]);
        const double length = std::sqrt(normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]);
        // The ring's normal points the way the skin travels when along; the end cap is pushed that way, the start cap back.
        const double push = length > 1e-12 ? fan[end ? 1 : 0] * ((along == end) ? 1 : -1) / length : 0;
        for (size_t k = 0; k < 3; ++k) at[k] += normal[k] * push;
        const int32_t middle = m->AddVertex(at[0], at[1], at[2]);
        middles.emplace_back(middle, j);
        for (size_t i = 0; i < n; ++i) {
            if (m->AddFace({vs[i], vs[(i + 1) % n], middle}, 0, uv.data()) == kNone) return false;
        }
        return true;
    };
    // The end cap looks the way the skin travels: the ring as listed when its
    // normal does. The start cap looks back.
    if ((caps == "start" || caps == "both") && !cap(0, !rightward)) {
        error = "loft: the first ring names one vertex twice";
        return false;
    }
    if ((caps == "end" || caps == "both") && !cap(count - 1, rightward)) {
        error = "loft: the last ring names one vertex twice";
        return false;
    }
    if (!ApplyLayers(op, "loft", "ring", count, n, [&](size_t g) { return index[g]; }, *m, error)) return false;
    for (const auto& [middle, j] : middles) {
        if (m->HasWeights()) {
            std::map<uint16_t, double> sum;
            for (int32_t v : index[j]) {
                const VertexWeights& w = m->Weights()[static_cast<size_t>(v)];
                for (int k = 0; k < 4; ++k) {
                    if (w.weight[k] > 0) sum[w.joint[k]] += w.weight[k];
                }
            }
            if (!sum.empty()) m->SetWeights(middle, NormalisedWeights(std::vector<std::pair<uint16_t, double>>(sum.begin(), sum.end())));
        }
        std::vector<std::pair<std::string, float>> means;
        for (const FloatLayer& layer : m->FloatLayers()) {
            double total = 0;
            for (int32_t v : index[j]) total += layer.values[static_cast<size_t>(v)];
            means.emplace_back(layer.name, static_cast<float>(total / static_cast<double>(n)));
        }
        for (const auto& [name, value] : means) m->SetFloat(name, middle, value);
    }
    std::string why;
    if (!m->Validate(&why)) {
        error = "loft: the rings do not make a mesh (" + why + ")";
        return false;
    }
    Finish(std::move(m), firstVert, firstEdge, firstFace, "Loft " + Count(count, "ring", "rings"), out);
    return true;
}

} // namespace

bool IsBuildingOp(const std::string& name) {
    return name == "build" || name == "loft" || name == "weights" || name == "attribute";
}

bool RunBuildingOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string name = op.StringOr("op", "");
    if (name == "build") return RunBuild(op, mesh, out, error);
    if (name == "loft") return RunLoft(op, mesh, out, error);
    return RunSetLayer(op, mesh, out, error);
}

} // namespace magerie::mesh
