#include "mesh/MeshLiveOp.h"

#include "json/Json.h"
#include "mesh/MeshModeling.h"
#include "mesh/MeshNav.h"
#include "mesh/MeshRebuild.h"
#include "mesh/MeshStack.h"
#include "mesh/MeshSymmetry.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie::mesh {

namespace {

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", v);
    return buf;
}

// The mode's selected ids, as a JSON array ("" when none).
std::string SelectedIds(const MeshData& m, PickKind mode, size_t* count = nullptr) {
    std::vector<uint32_t> ids;
    if (mode == PickKind::Vertex) for (const Vertex& v : m.Vertices()) { if (v.flags & kSelected) ids.push_back(v.id); }
    if (mode == PickKind::Edge) for (const Edge& e : m.Edges()) { if (e.flags & kSelected) ids.push_back(e.id); }
    if (mode == PickKind::Face) for (const Face& f : m.Faces()) { if (f.flags & kSelected) ids.push_back(f.id); }
    std::sort(ids.begin(), ids.end());
    if (count) *count = ids.size();
    if (ids.empty()) return {};
    std::string s = "[";
    for (size_t i = 0; i < ids.size(); ++i) s += (i ? "," : "") + std::to_string(ids[i]);
    return s + "]";
}

const char* KeyOf(PickKind mode) {
    return mode == PickKind::Vertex ? "verts" : mode == PickKind::Edge ? "edges" : "faces";
}

bool HasQuad(const MeshData& m) {
    for (const Face& f : m.Faces()) if (f.corners == 4) return true;
    return false;
}

// Runs a record on the mesh without touching it: the result, or null.
std::shared_ptr<MeshData> DryRun(const std::string& opJson, const MeshData& m) {
    json::Value op;
    if (opJson.empty() || !json::Parse(opJson, op)) return nullptr;
    OpOutcome out;
    std::string error;
    if (!RunModelingOp(op, m, out, error)) return nullptr;
    return out.replacement;
}

bool ScreenOf(const PickView& v, const Vec3& p, double& sx, double& sy) {
    double depth = 0;
    const double q[3] = {p[0], p[1], p[2]};
    return mesh::Project(v.camera, v.Aspect(), v.width, v.height, q, sx, sy, depth);
}

// Metres per screen pixel at a point, along the camera's right.
double MetresPerPixel(const PickView& v, const Vec3& p) {
    const CameraBasis b = BasisOf(v.camera);
    double x0, y0, x1, y1;
    if (!ScreenOf(v, p, x0, y0) || !ScreenOf(v, p + Vec3{b.right[0], b.right[1], b.right[2]}, x1, y1)) return 0.01;
    const double px = std::hypot(x1 - x0, y1 - y0);
    return px > 1e-6 ? 1.0 / px : 0.01;
}

} // namespace

std::string WithSymmetry(const std::string& op, const std::string& axis) {
    if (axis.empty() || op.size() < 2 || op.back() != '}') return op;
    return op.substr(0, op.size() - 1) + ",\"symmetry\":\"" + axis + "\"}";
}

std::string WithParams(const std::string& op, const std::string& params) {
    if (op.size() < 2 || params.size() <= 2 || params.front() != '{' || params.back() != '}') return op;
    return op.substr(0, op.size() - 1) + "," + params.substr(1, params.size() - 2) + "}";
}

std::string UnpairedNotice(const MeshData& mesh, const std::string& axis, bool faces, const std::string& params) {
    json::Value given;
    const json::Value* t = !params.empty() && json::Parse(params, given) && given.IsObject() ? given.Find("tolerance") : nullptr;
    const double tolerance = t && t->IsNumber() && t->AsNumber() > 0 ? t->AsNumber() : -1;
    const int a = SymmetryAxisOf(axis);
    return UnpairedWords(FindUnpaired(mesh, a, tolerance), faces, a);
}

std::vector<float> RefusalMarks(const MeshData& mesh, const std::string& opJson) {
    std::vector<float> out;
    json::Value op;
    if (!json::Parse(opJson, op) || !op.IsObject() || op.StringOr("op", "") != "symmetrize") return out;
    for (int32_t v : SymmetrizeMisses(op, mesh)) {
        const float* co = mesh.Vertices()[static_cast<size_t>(v)].co;
        out.insert(out.end(), {co[0], co[1], co[2]});
    }
    return out;
}

bool IsLiveOpName(const std::string& name) {
    return name == "extrude" || name == "inset" || name == "bevel" || name == "loopCut" || name == "knife" || name == "edgeSlide" ||
           name == "shrinkFatten" || name == "vertexSlide";
}

bool IsAmountOpName(const std::string& name) {
    return name == "extrude" || name == "inset" || name == "bevel" || name == "shrinkFatten" || name == "loopCut";
}

std::string SelectedVertexIds(const MeshData& m, PickKind mode) {
    std::vector<uint8_t> mark(m.Vertices().size(), 0);
    if (mode == PickKind::Vertex) {
        for (size_t i = 0; i < m.Vertices().size(); ++i) if (m.Vertices()[i].flags & kSelected) mark[i] = 1;
    } else if (mode == PickKind::Edge) {
        for (const Edge& e : m.Edges()) if (e.flags & kSelected) mark[static_cast<size_t>(e.v[0])] = mark[static_cast<size_t>(e.v[1])] = 1;
    } else if (mode == PickKind::Face) {
        for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f)
            if (m.Faces()[static_cast<size_t>(f)].flags & kSelected) for (int32_t v : m.FaceVertices(f)) mark[static_cast<size_t>(v)] = 1;
    }
    std::vector<uint32_t> ids;
    for (size_t i = 0; i < mark.size(); ++i) if (mark[i]) ids.push_back(m.Vertices()[i].id);
    std::sort(ids.begin(), ids.end());
    if (ids.empty()) return {};
    std::string s = "[";
    for (size_t i = 0; i < ids.size(); ++i) s += (i ? "," : "") + std::to_string(ids[i]);
    return s + "]";
}

const char* LiveOpWord(const LiveOp& live) {
    if (live.name == "extrude") return "Extrude";
    if (live.name == "inset") return "Inset";
    if (live.name == "bevel") return "Bevel";
    if (live.name == "shrinkFatten") return "Shrink/Fatten";
    if (live.name == "vertexSlide") return "Slide";
    return "";
}

namespace {

std::string AllFaceIds(const MeshData& m) {
    if (m.Faces().empty()) return {};
    std::vector<uint32_t> ids;
    for (const Face& f : m.Faces()) ids.push_back(f.id);
    std::sort(ids.begin(), ids.end());
    std::string s = "[";
    for (size_t i = 0; i < ids.size(); ++i) s += (i ? "," : "") + std::to_string(ids[i]);
    return s + "]";
}

// Object Mode's ops: the whole mesh.
std::string ObjectOp(const MeshData& m, const std::string& name) {
    const std::string all = AllFaceIds(m);
    if (all.empty()) return {};
    if (name == "fill") {
        for (int32_t e = 0; e < static_cast<int32_t>(m.Edges().size()); ++e)
            if (m.EdgeFaces(e).size() == 1) return "{\"op\":\"fill\"}";
        return {};
    }
    if (name == "flip" || name == "subdivide") return "{\"op\":\"" + name + "\",\"faces\":" + all + "}";
    if (name == "shadeSmooth" || name == "shadeFlat") return std::string("{\"op\":\"shade\",\"smooth\":") + (name == "shadeSmooth" ? "true" : "false") + "}";
    return {};
}

std::string KnifePath(const std::vector<std::string>& points) {
    std::string s = "{\"op\":\"knife\",\"path\":[";
    for (size_t i = 0; i < points.size(); ++i) s += (i ? "," : "") + points[i];
    return s + "]}";
}

} // namespace

std::string SelectionOp(const MeshData& m, PickKind mode, const std::string& name, const std::string& at) {
    // Unwrap: the selected faces in Face mode, else the whole mesh. Pack:
    // the whole mesh's islands, once it has UVs.
    if (name == "unwrap") {
        if (m.Faces().empty()) return {};
        const std::string faces = mode == PickKind::Face ? SelectedIds(m, mode) : std::string();
        return faces.empty() ? "{\"op\":\"unwrap\"}" : "{\"op\":\"unwrap\",\"faces\":" + faces + "}";
    }
    if (name == "pack") return m.HasUVs() ? "{\"op\":\"pack\"}" : std::string();
    // The UV Editor's Flip and Unstack: the islands of the selected faces.
    if (name == "uvFlip" || name == "unstack") {
        const std::string faces = mode == PickKind::Face && m.HasUVs() ? SelectedIds(m, mode) : std::string();
        if (faces.empty()) return {};
        return name == "uvFlip" ? "{\"op\":\"uvFlip\",\"faces\":" + faces + "}" : "{\"op\":\"pack\",\"unstack\":" + faces + "}";
    }
    if (name == "trisToQuads") {
        // The whole mesh in Object Mode, the selected faces in Face Mode.
        if (mode == PickKind::Object) return "{\"op\":\"trisToQuads\"}";
        const std::string faces = mode == PickKind::Face ? SelectedIds(m, mode) : std::string();
        return faces.empty() ? std::string() : "{\"op\":\"trisToQuads\",\"faces\":" + faces + "}";
    }
    if (name == "triangulate") {
        if (mode == PickKind::Object) return "{\"op\":\"triangulate\"}";
        const std::string faces = mode == PickKind::Face ? SelectedIds(m, mode) : std::string();
        return faces.empty() ? std::string() : "{\"op\":\"triangulate\",\"faces\":" + faces + "}";
    }
    if (name == "symmetrize") {
        // The selected faces in Face Mode (a shoulder), else the whole mesh;
        // `at` names the side kept. The viewport adds the axis.
        if (m.Faces().empty()) return {};
        const std::string side = at == "-" ? "-" : "+";
        const std::string faces = mode == PickKind::Face ? SelectedIds(m, mode) : std::string();
        return "{\"op\":\"symmetrize\",\"side\":\"" + side + "\"" + (faces.empty() ? std::string() : ",\"faces\":" + faces) + "}";
    }
    if (name == "smooth" || name == "relax") {
        // Blender's Smooth Vertices, Maya's Relax: the selection's vertices.
        if (mode == PickKind::Object) return {};
        const std::string verts = SelectedVertexIds(m, mode);
        return verts.empty() ? std::string() : "{\"op\":\"" + name + "\",\"verts\":" + verts + "}";
    }
    if (mode == PickKind::Object) return ObjectOp(m, name);
    size_t n = 0;
    const std::string ids = SelectedIds(m, mode, &n);
    if (IsLiveOpName(name) && name != "extrude" && name != "inset" && name != "bevel") return {};   // a tool
    if (ids.empty()) return {};
    const std::string head = "{\"op\":\"" + name + "\",\"" + KeyOf(mode) + "\":" + ids;
    if (name == "extrude" || name == "inset") return mode == PickKind::Face ? head + "}" : std::string();
    if (name == "bevel") return mode == PickKind::Edge ? head + ",\"width\":0.001}" : std::string();
    if (name == "merge") return mode == PickKind::Vertex && n >= 2 ? head + ",\"at\":\"" + (at == "distance" ? "distance" : "centre") + "\"}" : std::string();
    if (name == "bridge") return mode != PickKind::Vertex ? head + "}" : std::string();
    if (name == "dissolve" || name == "delete") return head + "}";
    if (name == "fill") return mode == PickKind::Edge ? head + "}" : std::string();
    // Duplicate at "part" (Cmd+D): the copy in new parts, named after theirs.
    if (name == "duplicate") return mode == PickKind::Face ? head + (at == "part" ? ",\"part\":\"new\"}" : "}") : std::string();
    if (name == "flip" || name == "subdivide") return mode == PickKind::Face ? head + "}" : std::string();
    if (name == "connect") return mode != PickKind::Face ? head + "}" : std::string();
    if (name == "shadeSmooth" || name == "shadeFlat")
        return mode == PickKind::Face ? std::string("{\"op\":\"shade\",\"smooth\":") + (name == "shadeSmooth" ? "true" : "false") + ",\"faces\":" + ids + "}" : std::string();
    if (name == "markHard" || name == "markSoft")
        return mode == PickKind::Edge ? std::string("{\"op\":\"shade\",\"") + (name == "markHard" ? "sharp" : "soft") + "\":" + ids + "}" : std::string();
    if (name == "markSeam" || name == "clearSeam")
        return mode == PickKind::Edge ? std::string("{\"op\":\"seam\",\"") + (name == "markSeam" ? "mark" : "clear") + "\":" + ids + "}" : std::string();
    // Split at Selected Loops (MeshParts.h): the selected edges cut the faces into submeshes.
    if (name == "splitAtLoops") return mode == PickKind::Edge ? "{\"op\":\"splitAtLoops\",\"edges\":" + ids + "}" : std::string();
    return {};
}

std::string AvailableOpsJson(const MeshData& m, PickKind mode, int symmetryAxis) {
    const char* names[] = {"extrude", "inset", "bevel", "merge", "bridge", "dissolve", "delete",
                           "fill", "flip", "duplicate", "subdivide", "connect"};
    std::string s = "{\"loopCut\":";
    s += mode != PickKind::Object && HasQuad(m) ? "true" : "false";
    s += std::string(",\"knife\":") + (mode != PickKind::Object && !m.Faces().empty() ? "true" : "false");
    s += std::string(",\"edgeSlide\":") + (mode == PickKind::Edge && !SelectedIds(m, mode).empty() ? "true" : "false");
    // The shaping tools (MeshShaping.h): on any selection's vertices; Slide
    // Vertex in Vertex Mode.
    const bool verts = mode != PickKind::Object && !SelectedVertexIds(m, mode).empty();
    for (const char* name : {"shrinkFatten", "smooth", "relax"}) s += std::string(",\"") + name + "\":" + (verts ? "true" : "false");
    s += std::string(",\"vertexSlide\":") + (verts && mode == PickKind::Vertex ? "true" : "false");
    for (const char* name : names) {
        const bool ok = DryRun(SelectionOp(m, mode, name, "centre"), m) != nullptr;
        s += std::string(",\"") + name + "\":" + (ok ? "true" : "false");
    }
    // Shading and seams mark no shape: each applies when it would change a
    // mark, on the selection (every face in Object Mode): Mark Seam with an
    // edge not yet a seam, Clear Seam with one that is, and so on. Unwrap
    // and pack are never dry run (an unwrap solves).
    auto changes = [&](const std::string& name) {
        struct Mark { const char* name; bool edges; uint8_t flag; bool sets; };
        static const Mark kMarks[] = {
            {"shadeSmooth", false, kSmooth, true}, {"shadeFlat", false, kSmooth, false},
            {"markHard", true, kSharp, true}, {"markSoft", true, kSharp, false},
            {"markSeam", true, kSeam, true}, {"clearSeam", true, kSeam, false},
        };
        for (const Mark& k : kMarks) {
            if (name != k.name) continue;
            auto differs = [&](uint8_t flags) {
                if (flags & kUntouchable) return false;
                if (mode != PickKind::Object && !(flags & kSelected)) return false;
                return ((flags & k.flag) != 0) != k.sets;
            };
            if (k.edges) {
                for (const Edge& e : m.Edges()) if (differs(e.flags)) return true;
            } else {
                for (const Face& f : m.Faces()) if (differs(f.flags)) return true;
            }
            return false;
        }
        return true;
    };
    for (const char* name : {"shadeSmooth", "shadeFlat", "markHard", "markSoft", "markSeam", "clearSeam", "unwrap", "pack", "splitAtLoops"})
        s += std::string(",\"") + name + "\":" + (!SelectionOp(m, mode, name, "").empty() && changes(name) ? "true" : "false");
    s += std::string(",\"uvFlip\":") + (!SelectionOp(m, mode, "uvFlip", "").empty() ? "true" : "false");
    // Unstack: a selected face's island lies on its mirror (MeshStack.h).
    bool stacked = false;
    if (!SelectionOp(m, mode, "unstack", "").empty()) {
        std::vector<uint8_t> named(m.Faces().size(), 0);
        for (size_t f = 0; f < named.size(); ++f) named[f] = (m.Faces()[f].flags & kSelected) && !(m.Faces()[f].flags & kHidden) ? 1 : 0;
        stacked = AnyStacked(m, symmetryAxis < 0 ? 0 : symmetryAxis, named);
    }
    s += std::string(",\"unstack\":") + (stacked ? "true" : "false");
    // Tris to Quads applies where two triangles meet (both selected in Face
    // Mode), without a dry run: the join itself is the cost.
    bool pair = false;
    if (mode == PickKind::Object || mode == PickKind::Face) {
        auto open = [&](int32_t f) {
            const Face& face = m.Faces()[f];
            return face.corners == 3 && !(face.flags & kUntouchable) && (mode == PickKind::Object || (face.flags & kSelected));
        };
        for (int32_t e = 0; e < static_cast<int32_t>(m.Edges().size()) && !pair; ++e) {
            const std::vector<int32_t> fs = m.EdgeFaces(e);
            pair = fs.size() == 2 && open(fs[0]) && open(fs[1]);
        }
    }
    s += std::string(",\"trisToQuads\":") + (pair ? "true" : "false");
    // Triangulate: a face of four corners or more (selected in Face Mode).
    bool polygon = false;
    if (mode == PickKind::Object || mode == PickKind::Face) {
        for (const Face& f : m.Faces()) {
            if (f.corners >= 4 && !(f.flags & kUntouchable) && (mode == PickKind::Object || (f.flags & kSelected))) { polygon = true; break; }
        }
    }
    s += std::string(",\"triangulate\":") + (polygon ? "true" : "false");
    // Mirror and Symmetrize take the whole mesh, in any mode (Symmetrize the
    // selected faces in Face Mode); never dry run.
    s += std::string(",\"mirror\":") + (m.Faces().empty() ? "false" : "true");
    s += std::string(",\"symmetrize\":") + (m.Faces().empty() ? "false" : "true");
    return s + "}";
}

bool BeginLiveOp(const std::string& name, const MeshData& m, PickKind mode, const PickView& view, double sx, double sy,
                 LiveOp& live, const std::string& symmetry, const std::string& soft) {
    if (!IsLiveOpName(name) || mode == PickKind::Object) return false;
    live = LiveOp{};
    live.name = name;
    live.symmetry = symmetry;
    live.startX = sx;
    live.startY = sy;
    if (name == "shrinkFatten") {
        live.ids = SelectedVertexIds(m, mode);
        if (live.ids.empty()) return false;
        live.soft = soft;
        Vec3 c{0, 0, 0};
        json::Value ids;
        json::Parse(live.ids, ids);
        for (const json::Value& id : ids.AsArray()) c = c + PositionOf(m, m.IndexOfVertex(static_cast<uint32_t>(id.AsNumber())));
        c = c * (1.0 / static_cast<double>(ids.AsArray().size()));
        for (int k = 0; k < 3; ++k) live.pivot[k] = c[k];
    } else if (name == "vertexSlide") {
        if (mode != PickKind::Vertex) return false;
        for (int32_t v = 0; v < static_cast<int32_t>(m.Vertices().size()); ++v) {
            if (!(m.Vertices()[static_cast<size_t>(v)].flags & kSelected)) continue;
            std::vector<uint32_t> next;
            for (int32_t e : m.VertexEdges(v)) {
                const Edge& ed = m.Edges()[static_cast<size_t>(e)];
                const int32_t u = ed.v[0] == v ? ed.v[1] : ed.v[0];
                if (!(m.Vertices()[static_cast<size_t>(u)].flags & kHidden)) next.push_back(m.Vertices()[static_cast<size_t>(u)].id);
            }
            if (next.empty()) continue;
            std::sort(next.begin(), next.end());
            live.slideVerts.push_back(m.Vertices()[static_cast<size_t>(v)].id);
            live.slideNext.push_back(std::move(next));
        }
        if (live.slideVerts.empty()) return false;
        const Vec3 p = PositionOf(m, m.IndexOfVertex(live.slideVerts[0]));
        for (int k = 0; k < 3; ++k) live.pivot[k] = p[k];
    } else if (name == "loopCut") {
        if (!HasQuad(m)) return false;
    } else if (name == "knife") {
        if (m.Faces().empty()) return false;
    } else if (name == "edgeSlide") {
        if (mode != PickKind::Edge) return false;
        live.ids = SelectedIds(m, mode);
        if (live.ids.empty()) return false;
        // The first selected edge's rails at its first end, one each side.
        int32_t e0 = kNone;
        for (int32_t e = 0; e < static_cast<int32_t>(m.Edges().size()); ++e) {
            if ((m.Edges()[e].flags & kSelected) && (e0 == kNone || m.Edges()[e].id < m.Edges()[e0].id)) e0 = e;
        }
        const Edge& ed = m.Edges()[static_cast<size_t>(e0)];
        const Vec3 from = PositionOf(m, ed.v[0]);
        for (int k = 0; k < 3; ++k) live.from[k] = from[k];
        int sideCount = 0;
        for (int32_t f : m.EdgeFaces(e0)) {
            if (sideCount == 2) break;
            const auto vs = m.FaceVertices(f);
            const size_t n = vs.size();
            size_t k = 0;
            while (k < n && vs[k] != ed.v[0]) ++k;
            if (k == n) continue;
            const int32_t prev = vs[(k + n - 1) % n], next = vs[(k + 1) % n];
            const Vec3 end = PositionOf(m, prev == ed.v[1] ? next : prev);
            for (int c = 0; c < 3; ++c) live.rail[sideCount][c] = end[c];
            live.side[sideCount] = m.Faces()[static_cast<size_t>(f)].id;
            ++sideCount;
        }
        if (sideCount == 0) return false;
    } else {
        if (!DryRun(SelectionOp(m, mode, name, "centre"), m)) return false;
        live.ids = SelectedIds(m, mode);
        // The pivot: the middle of the selection's corners; extrude's normal.
        Vec3 c{0, 0, 0}, n{0, 0, 0};
        size_t count = 0;
        for (int32_t f = 0; f < static_cast<int32_t>(m.Faces().size()); ++f) {
            const bool chosen = mode == PickKind::Face ? (m.Faces()[f].flags & kSelected) != 0 : false;
            if (chosen) n = n + UnitNormal(m, f);
        }
        for (int32_t v = 0; v < static_cast<int32_t>(m.Vertices().size()); ++v) {
            if (m.Vertices()[v].flags & kSelected) {
                c = c + PositionOf(m, v);
                ++count;
            }
        }
        if (count) c = c * (1.0 / count);
        n = Unit(n);
        for (int k = 0; k < 3; ++k) {
            live.pivot[k] = c[k];
            live.normal[k] = n[k];
        }
    }
    UpdateLiveOp(live, m, view, sx, sy);
    return true;
}

namespace {

// The record of extrude, inset or bevel at `amount` metres ("" when none).
std::string AmountRecord(const LiveOp& live, double amount) {
    if (live.name == "extrude") return "{\"op\":\"extrude\",\"faces\":" + live.ids + ",\"distance\":" + Num(amount) + "}";
    if (amount <= 1e-5) return std::string();
    if (live.name == "inset") return "{\"op\":\"inset\",\"faces\":" + live.ids + ",\"thickness\":" + Num(amount) + "}";
    if (live.name == "bevel") return "{\"op\":\"bevel\",\"edges\":" + live.ids + ",\"width\":" + Num(amount) + "}";
    return std::string();
}

// Shrink/Fatten at `amount` metres, its soft selection with it.
std::string ShrinkRecord(const LiveOp& live, double amount) {
    if (std::fabs(amount) <= 1e-6) return std::string();
    return "{\"op\":\"shrinkFatten\",\"verts\":" + live.ids + ",\"distance\":" + Num(amount) +
           (live.soft.empty() ? std::string() : ",\"soft\":" + live.soft) + "}";
}

// Slide Vertex at `factor` along the chosen edges.
std::string SlideRecord(const LiveOp& live, double factor) {
    if (factor <= 1e-4 || live.toward.empty()) return std::string();
    std::string verts = "[";
    for (size_t i = 0; i < live.slideVerts.size(); ++i) verts += (i ? "," : "") + std::to_string(live.slideVerts[i]);
    return "{\"op\":\"vertexSlide\",\"verts\":" + verts + "],\"toward\":" + live.toward + ",\"factor\":" + Num(factor) + "}";
}

// Each slid vertex's edge most along the pointer's way on screen (dx, dy),
// as a JSON id array; and how far along its own edge the first vertex is
// moved, 0 to 1.
double ChooseSlide(LiveOp& live, const MeshData& m, const PickView& view, double dx, double dy) {
    const double len = std::hypot(dx, dy);
    std::string toward = "[";
    double factor = 0;
    for (size_t i = 0; i < live.slideVerts.size(); ++i) {
        const Vec3 p = PositionOf(m, m.IndexOfVertex(live.slideVerts[i]));
        double px, py;
        uint32_t best = live.slideNext[i][0];
        double bestDot = -2, bestEx = 0, bestEy = 0;
        if (ScreenOf(view, p, px, py)) {
            for (uint32_t u : live.slideNext[i]) {
                double ux, uy;
                if (!ScreenOf(view, PositionOf(m, m.IndexOfVertex(u)), ux, uy)) continue;
                const double ex = ux - px, ey = uy - py, el = std::hypot(ex, ey);
                if (el < 1e-6) continue;
                const double d = len > 1e-9 ? (ex * dx + ey * dy) / (el * len) : 0;
                if (d > bestDot) { bestDot = d; best = u; bestEx = ex; bestEy = ey; }
            }
        }
        if (i == 0) {
            const double el2 = bestEx * bestEx + bestEy * bestEy;
            factor = el2 > 1e-9 ? std::clamp((dx * bestEx + dy * bestEy) / el2, 0.0, 1.0) : 0.0;
        }
        toward += (i ? "," : "") + std::to_string(best);
    }
    live.toward = toward + "]";
    return factor;
}

// A face's normal scaled by its area (Newell's).
Vec3 AreaNormal(const MeshData& m, int32_t face) {
    const auto vs = m.FaceVertices(face);
    Vec3 n{0, 0, 0};
    for (size_t i = 0; i < vs.size(); ++i) n = n + Cross(PositionOf(m, vs[i]), PositionOf(m, vs[(i + 1) % vs.size()]));
    return n * 0.5;
}

// An inset folds a face when its inner face has shrunk past nothing: the
// inner face (it keeps the selected face's id) turns over, or turns half
// round, which its normal alone does not show; so every edge of it must
// still run the way the face's edge did, and the face keep a hundredth of
// its area.
bool InsetFolds(const MeshData& before, const MeshData& after) {
    for (int32_t was = 0; was < static_cast<int32_t>(before.Faces().size()); ++was) {
        if (!(before.Faces()[static_cast<size_t>(was)].flags & kSelected)) continue;
        const int32_t f = after.IndexOfFace(before.Faces()[static_cast<size_t>(was)].id);
        if (f < 0) continue;
        const Vec3 a = AreaNormal(before, was);
        const double area = Length(a);
        if (area < 1e-12) continue;
        if (Dot(AreaNormal(after, f), a) / area < area * 0.01) return true;
        const auto p = before.FaceVertices(was), q = after.FaceVertices(f);
        if (p.size() != q.size()) continue;
        const size_t n = p.size();
        for (size_t i = 0; i < n; ++i) {
            const Vec3 e0 = PositionOf(before, p[(i + 1) % n]) - PositionOf(before, p[i]);
            const Vec3 e1 = PositionOf(after, q[(i + 1) % n]) - PositionOf(after, q[i]);
            if (Dot(e0, e1) <= 0) return true;
        }
    }
    return false;
}

bool Show(LiveOp& live, const MeshData& m, const std::string& plain) {
    const std::string op = plain.empty() ? plain : WithSymmetry(plain, live.symmetry);
    if (op == live.op) return false;
    live.preview = DryRun(op, m);
    live.op = live.preview ? op : std::string();
    return true;
}

} // namespace

std::string AmountOp(const MeshData& m, PickKind mode, const std::string& name, double amount) {
    if (!std::isfinite(amount)) return {};
    LiveOp live;
    live.name = name;
    if (name == "extrude" || name == "inset") {
        if (mode != PickKind::Face) return {};
        live.ids = SelectedIds(m, mode);
    } else if (name == "bevel") {
        if (mode != PickKind::Edge) return {};
        live.ids = SelectedIds(m, mode);
    } else if (name == "shrinkFatten") {
        if (mode == PickKind::Object) return {};
        live.ids = SelectedVertexIds(m, mode);
    } else if (name == "loopCut") {
        // The ring of the first selected edge, at the factor along it.
        if (mode != PickKind::Edge) return {};
        int32_t first = kNone;
        for (int32_t e = 0; e < static_cast<int32_t>(m.Edges().size()); ++e)
            if ((m.Edges()[e].flags & kSelected) && (first == kNone || m.Edges()[e].id < m.Edges()[first].id)) first = e;
        if (first == kNone) return {};
        return "{\"op\":\"loopCut\",\"edge\":" + std::to_string(m.Edges()[static_cast<size_t>(first)].id) +
               ",\"factor\":" + Num(std::clamp(amount, 0.02, 0.98)) + "}";
    } else {
        return {};
    }
    if (live.ids.empty()) return {};
    return name == "shrinkFatten" ? ShrinkRecord(live, amount) : AmountRecord(live, amount);
}

std::string CommandRecord(const std::string& name, const std::string& at, const std::string& params, const std::string& op) {
    if (name == "knife" || name == "edgeSlide" || name == "vertexSlide") return {};
    std::string out = "{\"name\":" + json::Quote(name) + ",\"at\":" + json::Quote(at) + ",\"params\":";
    if (IsAmountOpName(name)) {
        json::Value record;
        if (!json::Parse(op, record) || !record.IsObject()) return {};
        const char* key = name == "inset" ? "thickness" : name == "bevel" ? "width" : name == "loopCut" ? "factor" : "distance";
        const json::Value* v = record.Find(key);
        if (!v || !v->IsNumber()) return {};
        return out + "{\"amount\":" + Num(v->AsNumber()) + "}}";
    }
    json::Value given;
    const bool hasParams = !params.empty() && json::Parse(params, given) && given.IsObject();
    return out + (hasParams ? params : std::string("{}")) + "}";
}

bool LiveOpTakesNumber(const LiveOp& live) {
    return live.name == "extrude" || live.name == "inset" || live.name == "bevel" || live.name == "shrinkFatten" || live.name == "vertexSlide";
}

bool SetLiveOpAmount(LiveOp& live, const MeshData& m, double amount) {
    if (!LiveOpTakesNumber(live)) return false;
    live.amount = amount;
    if (live.name == "shrinkFatten") {
        Show(live, m, ShrinkRecord(live, amount));
    } else if (live.name == "vertexSlide") {
        // A number before any move: along each vertex's first edge.
        if (live.toward.empty()) {
            std::string t = "[";
            for (size_t i = 0; i < live.slideNext.size(); ++i) t += (i ? "," : "") + std::to_string(live.slideNext[i][0]);
            live.toward = t + "]";
        }
        live.amount = std::clamp(amount, 0.0, 1.0);
        Show(live, m, SlideRecord(live, live.amount));
    } else {
        Show(live, m, AmountRecord(live, amount));
    }
    return true;
}

bool UpdateLiveOp(LiveOp& live, const MeshData& m, const PickView& view, double sx, double sy) {
    std::string op;
    const Vec3 pivot{live.pivot[0], live.pivot[1], live.pivot[2]};
    if (live.name == "extrude") {
        const Vec3 n{live.normal[0], live.normal[1], live.normal[2]};
        double x0, y0, x1, y1;
        double amount;
        if (ScreenOf(view, pivot, x0, y0) && ScreenOf(view, pivot + n, x1, y1) && std::hypot(x1 - x0, y1 - y0) > 2) {
            const double vx = x1 - x0, vy = y1 - y0;
            amount = ((sx - live.startX) * vx + (sy - live.startY) * vy) / (vx * vx + vy * vy);
        } else {
            amount = (live.startY - sy) * MetresPerPixel(view, pivot);
        }
        live.amount = amount;
        op = AmountRecord(live, amount);
    } else if (live.name == "inset" || live.name == "bevel") {
        live.amount = (sx - live.startX) * MetresPerPixel(view, pivot);
        // The pointer can ask more of an inset than the faces have: past
        // half their width the inner face turns inside out. It stops just
        // short of that instead.
        if (live.name == "inset" && live.amount > 1e-5) {
            auto folds = [&](double t) {
                const auto r = DryRun(WithSymmetry(AmountRecord(live, t), live.symmetry), m);
                return !r || InsetFolds(m, *r);
            };
            if (folds(live.amount)) {
                double lo = 0, hi = live.amount;
                for (int i = 0; i < 14; ++i) {
                    const double mid = (lo + hi) / 2;
                    (folds(mid) ? hi : lo) = mid;
                }
                live.amount = lo * 0.98;
            }
        }
        op = AmountRecord(live, live.amount);
    } else if (live.name == "shrinkFatten") {
        // Right fattens, left shrinks, as inset widens.
        live.amount = (sx - live.startX) * MetresPerPixel(view, pivot);
        op = ShrinkRecord(live, live.amount);
    } else if (live.name == "vertexSlide") {
        const double dx = sx - live.startX, dy = sy - live.startY;
        live.amount = std::hypot(dx, dy) < 2 ? 0.0 : ChooseSlide(live, m, view, dx, dy);
        op = SlideRecord(live, live.amount);
    } else if (live.name == "knife") {
        live.hover.clear();
        const PickHit hit = Pick(m, view, PickKind::Edge, sx, sy);
        if (hit.Hit()) {
            const Edge& e = m.Edges()[static_cast<size_t>(hit.index)];
            double ax, ay, bx, by;
            if (ScreenOf(view, PositionOf(m, e.v[0]), ax, ay) && ScreenOf(view, PositionOf(m, e.v[1]), bx, by)) {
                const double dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
                const double t = len2 > 1e-9 ? std::clamp(((sx - ax) * dx + (sy - ay) * dy) / len2, 0.0, 1.0) : 0.5;
                // Near an end, the vertex itself.
                if (t < 0.1) live.hover = "{\"vert\":" + std::to_string(m.Vertices()[static_cast<size_t>(e.v[0])].id) + "}";
                else if (t > 0.9) live.hover = "{\"vert\":" + std::to_string(m.Vertices()[static_cast<size_t>(e.v[1])].id) + "}";
                else live.hover = "{\"edge\":" + std::to_string(e.id) + ",\"factor\":" + Num(t) + "}";
            }
        }
        std::vector<std::string> path = live.points;
        if (!live.hover.empty() && (path.empty() || path.back() != live.hover)) path.push_back(live.hover);
        if (path.size() >= 2) op = KnifePath(path);
        if (!op.empty() && !DryRun(WithSymmetry(op, live.symmetry), m)) op = live.points.size() >= 2 ? KnifePath(live.points) : std::string();
    } else if (live.name == "edgeSlide") {
        const Vec3 from{live.from[0], live.from[1], live.from[2]};
        double fx, fy;
        double best = 0;
        uint32_t face = 0;
        if (ScreenOf(view, from, fx, fy)) {
            for (int k = 0; k < 2; ++k) {
                if (!live.side[k]) continue;
                double rx, ry;
                if (!ScreenOf(view, Vec3{live.rail[k][0], live.rail[k][1], live.rail[k][2]}, rx, ry)) continue;
                const double vx = rx - fx, vy = ry - fy, len2 = vx * vx + vy * vy;
                if (len2 < 1) continue;
                const double t = ((sx - live.startX) * vx + (sy - live.startY) * vy) / len2;
                if (t > best) {
                    best = t;
                    face = live.side[k];
                }
            }
        }
        live.amount = std::min(best, 0.98);
        if (face && live.amount > 1e-3)
            op = "{\"op\":\"edgeSlide\",\"edges\":" + live.ids + ",\"face\":" + std::to_string(face) + ",\"factor\":" + Num(live.amount) + "}";
    } else if (live.name == "loopCut") {
        const PickHit hit = Pick(m, view, PickKind::Edge, sx, sy);
        if (hit.Hit()) {
            const Edge& e = m.Edges()[static_cast<size_t>(hit.index)];
            double ax, ay, bx, by;
            if (ScreenOf(view, PositionOf(m, e.v[0]), ax, ay) && ScreenOf(view, PositionOf(m, e.v[1]), bx, by)) {
                const double dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
                const double t = len2 > 1e-9 ? std::clamp(((sx - ax) * dx + (sy - ay) * dy) / len2, 0.02, 0.98) : 0.5;
                op = "{\"op\":\"loopCut\",\"edge\":" + std::to_string(e.id) + ",\"factor\":" + Num(t) + "}";
            }
        }
    }
    return Show(live, m, op);
}

std::vector<float> LiveOpMarks(const LiveOp& live, const MeshData& m) {
    std::vector<float> out;
    if (live.name != "knife") return out;
    std::vector<std::string> all = live.points;
    if (!live.hover.empty()) all.push_back(live.hover);
    for (const std::string& text : all) {
        json::Value p;
        if (!json::Parse(text, p) || !p.IsObject()) continue;
        Vec3 at{0, 0, 0};
        if (const json::Value* v = p.Find("vert"); v && v->IsNumber()) {
            const int32_t i = m.IndexOfVertex(static_cast<uint32_t>(v->AsNumber()));
            if (i == kNone) continue;
            at = PositionOf(m, i);
        } else if (const json::Value* e = p.Find("edge"); e && e->IsNumber()) {
            const int32_t i = m.IndexOfEdge(static_cast<uint32_t>(e->AsNumber()));
            if (i == kNone) continue;
            const Edge& ed = m.Edges()[static_cast<size_t>(i)];
            const double t = p.NumberOr("factor", 0.5);
            at = PositionOf(m, ed.v[0]) + (PositionOf(m, ed.v[1]) - PositionOf(m, ed.v[0])) * t;
        } else {
            continue;
        }
        for (int k = 0; k < 3; ++k) out.push_back(static_cast<float>(at[k]));
    }
    return out;
}

bool LiveOpClick(LiveOp& live, const MeshData& m, const PickView& view, double sx, double sy) {
    if (live.name != "knife") return false;
    UpdateLiveOp(live, m, view, sx, sy);
    // A click off the mesh applies the cut.
    if (live.hover.empty()) return false;
    if (!live.points.empty()) {
        if (live.points.back() == live.hover) return true;
        // A point the last one shares no face with is not taken.
        if (!DryRun(KnifePath({live.points.back(), live.hover}), m)) return true;
    }
    live.points.push_back(live.hover);
    UpdateLiveOp(live, m, view, sx, sy);
    return true;
}

} // namespace magerie::mesh
