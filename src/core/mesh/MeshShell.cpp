#include "mesh/MeshShell.h"

#include "json/Json.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <utility>

namespace magerie::mesh {

namespace {

using P3 = std::array<double, 3>;

// A corner of a face being cut: the vertex, and its UV in that face.
struct Corner {
    int32_t vert;
    float uv[2];
};

// A corner of the shell: the new vertex, and its UV.
struct Made {
    int32_t vert;
    float uv[2];
};

} // namespace

bool RunShell(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string by = op.StringOr("by", "");
    const FloatLayer* layer = IsLayerName(by) ? mesh.FindFloatLayer(by) : nullptr;
    if (!layer) {
        error = by.empty() ? "shell: by names the attribute that says where the shell is: { op: \"shell\", by: \"hair\", at: 0.5, lift: 0.01 }"
                           : "shell: no attribute \"" + by + "\" on this mesh (the attribute op sets one)";
        return false;
    }
    const double at = op.NumberOr("at", 0.5);
    const double lift = op.NumberOr("lift", NAN);
    const double taper = op.NumberOr("taper", 0);
    if (!std::isfinite(at) || !std::isfinite(lift) || !std::isfinite(taper) || taper < 0) {
        error = "shell: lift is the metres along the normals; at (default 0.5) and taper (0 or more) are numbers";
        return false;
    }
    const std::string liftBy = op.StringOr("liftBy", "");
    const FloatLayer* liftLayer = liftBy.empty() ? nullptr : (IsLayerName(liftBy) ? mesh.FindFloatLayer(liftBy) : nullptr);
    if (!liftBy.empty() && !liftLayer) {
        error = "shell: no attribute \"" + liftBy + "\" on this mesh for liftBy";
        return false;
    }
    const std::string keep = op.StringOr("keep", "above");
    if (keep != "above" && keep != "below") {
        error = "shell: keep is \"above\" or \"below\"";
        return false;
    }
    const double sign = keep == "above" ? 1 : -1;
    const json::Value* partValue = op.Find("part");
    double part = -1;
    if (partValue) {
        part = partValue->IsNumber() ? partValue->AsNumber() : -1;
        if (!std::isfinite(part) || part < 0 || part > 65535 || part != std::floor(part)) {
            error = "shell: part is a whole number, 0 to 65535";
            return false;
        }
    }
    std::vector<uint32_t> ids;
    bool named = false;
    if (!OpIds(op, "faces", ids, named)) {
        error = "shell: faces is an array of face ids";
        return false;
    }
    std::vector<int32_t> faces;
    if (named) {
        for (uint32_t id : ids) {
            const int32_t f = mesh.IndexOfFace(id);
            if (f == kNone) {
                error = "shell: no face " + std::to_string(id);
                return false;
            }
            faces.push_back(f);
        }
    } else {
        for (int32_t f = 0; f < static_cast<int32_t>(mesh.Faces().size()); ++f) faces.push_back(f);
    }

    const size_t nv = mesh.Vertices().size();
    // How far each vertex is inside: 0 on the cut, over 0 kept.
    std::vector<double> inside(nv);
    for (size_t i = 0; i < nv; ++i) inside[i] = sign * (static_cast<double>(layer->values[i]) - at);
    // Vertex normals from the whole mesh, so the shell's rim lifts the way
    // the skin beside it faces.
    std::vector<P3> normals(nv, P3{0, 0, 0});
    for (int32_t f = 0; f < static_cast<int32_t>(mesh.Faces().size()); ++f) {
        double n[3];
        mesh.FaceNormal(f, n);
        for (int32_t v : mesh.FaceVertices(f)) {
            for (int k = 0; k < 3; ++k) normals[static_cast<size_t>(v)][static_cast<size_t>(k)] += n[k];
        }
    }
    // Where the script says the cut crosses, by (kept, dropped) vertex.
    std::map<std::pair<int32_t, int32_t>, double> told;
    if (const json::Value* list = op.Find("crossings")) {
        const char* shape = "shell: crossings is [[a, b, t], ..]: two vertex ids and where the cut crosses between them, 0 at a to 1 at b";
        if (!list->IsArray()) {
            error = shape;
            return false;
        }
        for (const json::Value& entry : list->AsArray()) {
            if (!entry.IsArray() || entry.AsArray().size() != 3 || !entry.AsArray()[0].IsNumber() || !entry.AsArray()[1].IsNumber() || !entry.AsArray()[2].IsNumber()) {
                error = shape;
                return false;
            }
            const double ida = entry.AsArray()[0].AsNumber(), idb = entry.AsArray()[1].AsNumber(), t = entry.AsArray()[2].AsNumber();
            const bool whole = ida >= 1 && idb >= 1 && ida <= 4294967295.0 && idb <= 4294967295.0 && ida == std::floor(ida) && idb == std::floor(idb);
            const int32_t a = whole ? mesh.IndexOfVertex(static_cast<uint32_t>(ida)) : kNone;
            const int32_t b = whole ? mesh.IndexOfVertex(static_cast<uint32_t>(idb)) : kNone;
            if (a == kNone || b == kNone || a == b || !(t >= 0 && t <= 1)) {
                error = std::string(shape) + " (a crossing names a vertex this mesh has not, one vertex twice, or a t outside 0 to 1)";
                return false;
            }
            const bool ain = inside[static_cast<size_t>(a)] >= 0, bin = inside[static_cast<size_t>(b)] >= 0;
            if (ain == bin) continue;
            told[ain ? std::make_pair(a, b) : std::make_pair(b, a)] = ain ? t : 1 - t;
        }
    }
    const auto scaleAt = [&](int32_t v) { return liftLayer ? static_cast<double>(liftLayer->values[static_cast<size_t>(v)]) : 1.0; };
    const auto liftAt = [&](double d) { return taper > 0 ? lift * std::min(1.0, std::max(0.0, d / taper)) : lift; };
    const auto lifted = [&](P3 p, P3 n, double d, double scale) {
        const double len = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
        const double k = len > 1e-20 ? liftAt(d) * scale / len : 0;
        return P3{p[0] + n[0] * k, p[1] + n[1] * k, p[2] + n[2] * k};
    };

    auto m = std::make_shared<MeshData>(mesh);
    const size_t firstVert = nv, firstEdge = m->Edges().size(), firstFace = m->Faces().size();
    // A kept vertex's twin on the shell, and the new vertex where the cut
    // crosses between two vertices: one each, so the shell is one skin.
    std::vector<int32_t> twin(nv, kNone);
    std::map<std::pair<int32_t, int32_t>, int32_t> crossing;
    const auto twinOf = [&](int32_t v) {
        int32_t& t = twin[static_cast<size_t>(v)];
        if (t == kNone) {
            const Vertex& src = mesh.Vertices()[static_cast<size_t>(v)];
            const P3 p = lifted({src.co[0], src.co[1], src.co[2]}, normals[static_cast<size_t>(v)], inside[static_cast<size_t>(v)], scaleAt(v));
            t = m->AddVertex(p[0], p[1], p[2]);
            m->BlendVertexFrom(mesh, t, {{v, 1.0}});
        }
        return t;
    };
    // The corner where the cut crosses from kept `a` to dropped `b`.
    const auto cross = [&](const Corner& a, const Corner& b) {
        const double da = inside[static_cast<size_t>(a.vert)], db = inside[static_cast<size_t>(b.vert)];
        const auto said = told.find({a.vert, b.vert});
        const double t = said != told.end() ? said->second : da / (da - db);
        Made made;
        made.uv[0] = static_cast<float>(a.uv[0] + (b.uv[0] - a.uv[0]) * t);
        made.uv[1] = static_cast<float>(a.uv[1] + (b.uv[1] - a.uv[1]) * t);
        // A kept vertex on the cut itself is the crossing.
        if (t <= 0) {
            made.vert = twinOf(a.vert);
            return made;
        }
        const std::pair<int32_t, int32_t> key{a.vert, b.vert};
        auto found = crossing.find(key);
        if (found == crossing.end()) {
            const Vertex& va = mesh.Vertices()[static_cast<size_t>(a.vert)];
            const Vertex& vb = mesh.Vertices()[static_cast<size_t>(b.vert)];
            const P3& na = normals[static_cast<size_t>(a.vert)];
            const P3& nb = normals[static_cast<size_t>(b.vert)];
            P3 p, n;
            for (size_t k = 0; k < 3; ++k) {
                p[k] = va.co[k] + (static_cast<double>(vb.co[k]) - va.co[k]) * t;
                n[k] = na[k] + (nb[k] - na[k]) * t;
            }
            const P3 q = lifted(p, n, 0, scaleAt(a.vert) + (scaleAt(b.vert) - scaleAt(a.vert)) * t);
            const int32_t v = m->AddVertex(q[0], q[1], q[2]);
            m->BlendVertexFrom(mesh, v, {{a.vert, 1.0 - t}, {b.vert, t}});
            found = crossing.emplace(key, v).first;
        }
        made.vert = found->second;
        return made;
    };
    size_t added = 0;
    bool broken = false;
    // One polygon of the source, its kept side added to the shell.
    const auto addKept = [&](const std::vector<Corner>& poly, const Face& src) {
        std::vector<Made> kept;
        for (size_t i = 0; i < poly.size(); ++i) {
            const Corner& a = poly[i];
            const Corner& b = poly[(i + 1) % poly.size()];
            const bool ain = inside[static_cast<size_t>(a.vert)] >= 0, bin = inside[static_cast<size_t>(b.vert)] >= 0;
            if (ain) kept.push_back(Made{twinOf(a.vert), {a.uv[0], a.uv[1]}});
            if (ain != bin) kept.push_back(ain ? cross(a, b) : cross(b, a));
        }
        // A kept vertex on the cut comes out twice in a row: once is enough.
        std::vector<Made> ring;
        for (const Made& c : kept) {
            if (ring.empty() || ring.back().vert != c.vert) ring.push_back(c);
        }
        if (ring.size() > 1 && ring.front().vert == ring.back().vert) ring.pop_back();
        if (ring.size() < 3) return;
        std::vector<int32_t> vs;
        std::vector<float> uvs;
        for (const Made& c : ring) {
            vs.push_back(c.vert);
            uvs.push_back(c.uv[0]);
            uvs.push_back(c.uv[1]);
        }
        const int32_t f = m->AddFace(vs, src.flags, uvs.data());
        if (f == kNone) {
            broken = true;
            return;
        }
        m->MutableFaces()[static_cast<size_t>(f)].material = part >= 0 ? static_cast<uint16_t>(part) : src.material;
        ++added;
    };
    for (int32_t f : faces) {
        const Face src = mesh.Faces()[static_cast<size_t>(f)];
        std::vector<Corner> poly;
        size_t in = 0;
        for (int32_t l : mesh.FaceLoops(f)) {
            const Loop& loop = mesh.Loops()[static_cast<size_t>(l)];
            poly.push_back(Corner{loop.v, {loop.uv[0], loop.uv[1]}});
            if (inside[static_cast<size_t>(loop.v)] >= 0) ++in;
        }
        if (in == 0) continue;
        // A face wholly kept stays the face it was; one the cut crosses is
        // cut as triangles fanned from its first corner, so the line is
        // straight across each.
        if (in == poly.size() || poly.size() == 3) {
            addKept(poly, src);
        } else {
            for (size_t i = 1; i + 1 < poly.size(); ++i) addKept({poly[0], poly[i], poly[i + 1]}, src);
        }
    }
    std::string why;
    if (broken || !m->Validate(&why)) {
        error = "shell: the cut does not make a mesh" + (why.empty() ? std::string() : " (" + why + ")");
        return false;
    }
    if (added == 0) {
        error = "shell: nothing to cover: \"" + by + "\" is " + (sign > 0 ? "under " : "over ") + "the cut on every vertex of the faces";
        return false;
    }
    for (size_t i = firstVert; i < m->Vertices().size(); ++i) out.made.verts.push_back(m->Vertices()[i].id);
    for (size_t i = firstEdge; i < m->Edges().size(); ++i) out.made.edges.push_back(m->Edges()[i].id);
    for (size_t i = firstFace; i < m->Faces().size(); ++i) out.made.faces.push_back(m->Faces()[i].id);
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Shell of " + std::to_string(added) + (added == 1 ? " face" : " faces");
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace magerie::mesh
