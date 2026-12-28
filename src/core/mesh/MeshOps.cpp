#include "mesh/MeshOps.h"

#include "json/Json.h"
#include "mesh/MeshBuild.h"
#include "mesh/MeshShell.h"
#include "mesh/MeshJoin.h"
#include "mesh/MeshRig.h"
#include "mesh/MeshWear.h"
#include "mesh/MeshBindParts.h"
#include "mesh/MeshPartFrame.h"
#include "mesh/MeshSockets.h"
#include "mesh/MeshAttach.h"
#include "mesh/MeshPack.h"
#include "mesh/MeshStack.h"
#include "mesh/MeshUnwrap.h"
#include "mesh/MeshGltf.h"
#include "mesh/MeshModeling.h"
#include "mesh/MeshModify.h"
#include "mesh/MeshNormals.h"
#include "mesh/MeshParts.h"
#include "mesh/MeshSlots.h"
#include "mesh/MeshPrimitives.h"
#include "mesh/MeshSelect.h"
#include "mesh/MeshShaping.h"
#include "mesh/MeshWeightPaint.h"
#include "mesh/MeshSymmetry.h"
#include "mesh/parts/PartOp.h"
#include "mesh/anim/Keys.h"
#include "mesh/anim/ClipEdit.h"
#include "mesh/anim/Pose.h"
#include "mesh/checkbody/CheckBody.h"
#include "mesh/retarget/Conform.h"

#include <algorithm>
#include <map>
#include <cmath>
#include <cstdio>

namespace magerie::mesh {

namespace {

} // namespace

bool OpIds(const json::Value& op, const char* key, std::vector<uint32_t>& out, bool& present) {
    present = false;
    const json::Value* a = op.Find(key);
    if (!a) return true;
    if (!a->IsArray()) return false;
    present = true;
    for (const json::Value& v : a->AsArray()) {
        if (!v.IsNumber()) return false;
        const double d = v.AsNumber();
        if (!(d >= 1 && d <= 4294967295.0) || std::floor(d) != d) return false;
        out.push_back(static_cast<uint32_t>(d));
    }
    std::sort(out.begin(), out.end());
    out.erase(std::unique(out.begin(), out.end()), out.end());
    return true;
}

bool FacesOf(const json::Value& op, const MeshData& mesh, const char* name, std::vector<int32_t>& faces, std::string& error) {
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, "faces", ids, present)) {
        error = std::string(name) + ": faces is an array of face ids";
        return false;
    }
    if (present) {
        for (uint32_t id : ids) {
            const int32_t f = mesh.IndexOfFace(id);
            if (f == kNone) {
                error = std::string(name) + ": no face " + std::to_string(id);
                return false;
            }
            faces.push_back(f);
        }
    } else {
        // Every face an edit may change: a hidden or locked part's stay out.
        for (int32_t f = 0; f < static_cast<int32_t>(mesh.Faces().size()); ++f)
            if (!(mesh.Faces()[static_cast<size_t>(f)].flags & kUntouchable)) faces.push_back(f);
    }
    if (faces.empty()) {
        error = std::string(name) + (present ? ": faces names no face" : mesh.Faces().empty() ? ": the mesh has no faces" : ": every part is hidden or locked");
        return false;
    }
    return true;
}

namespace {

bool Numbers(const json::Value* a, size_t n, double* out) {
    if (!a || !a->IsArray() || a->AsArray().size() != n) return false;
    for (size_t i = 0; i < n; ++i) {
        const json::Value& v = a->AsArray()[i];
        if (!v.IsNumber() || !std::isfinite(v.AsNumber())) return false;
        out[i] = v.AsNumber();
    }
    return true;
}

std::string Plural(size_t n, const char* one, const char* many) {
    return std::to_string(n) + " " + (n == 1 ? one : many);
}

void AllIds(const MeshData& m, OpMade& made) {
    for (const Vertex& v : m.Vertices()) made.verts.push_back(v.id);
    for (const Edge& e : m.Edges()) made.edges.push_back(e.id);
    for (const Face& f : m.Faces()) made.faces.push_back(f.id);
    std::sort(made.verts.begin(), made.verts.end());
    std::sort(made.edges.begin(), made.edges.end());
    std::sort(made.faces.begin(), made.faces.end());
}

// A body that wears a Skeleton node's rig still wears it when its shape is
// replaced: the wire is still there, so the new shape takes the same joints
// (with no weights yet) and stays among the skeleton's wearers.
void KeepWorn(const MeshData& from, MeshData& to) {
    if (from.WornFrom().empty()) return;
    to.SetRig(from.SharedRig());
    to.SetWornFrom(from.WornFrom());
}

bool RunPrimitive(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    Shape shape;
    if (!ShapeFromName(op.StringOr("shape", ""), shape)) {
        error = "primitive: shape is one of cube, sphere, cylinder, cone, torus, plane";
        return false;
    }
    const json::Value* settingsValue = op.Find("settings");
    if (settingsValue && !settingsValue->IsObject() && !settingsValue->IsNull()) {
        error = "primitive: settings is an object";
        return false;
    }
    const PrimitiveSettings settings = ReadSettings(settingsValue);
    const json::Value* addValue = op.Find("add");
    if (addValue && !addValue->IsBool()) {
        error = "primitive: add is true or false";
        return false;
    }
    const json::Value* besideValue = op.Find("beside");
    if (besideValue && !besideValue->IsBool()) {
        error = "primitive: beside is true or false";
        return false;
    }
    const json::Value* partValue = op.Find("part");
    if (partValue && !(partValue->IsString() && partValue->AsString() == "new")) {
        error = "primitive: part is \"new\": with add, the shape in a submesh of its own";
        return false;
    }
    if (addValue && addValue->AsBool() && (!mesh.Faces().empty() || mesh.GetRig())) {
        // Added: the mesh kept as it is, the shape's vertices and faces
        // after it with new ids. The two do not touch (no vertex is shared),
        // so each stays its own linked part. A mesh of joints alone (a
        // Skeleton node's) keeps them too. With part "new", the shape is a
        // submesh of its own, named for it, and the selection. With beside, the shape stands
        // past the mesh's +X side, a quarter of its own width away, where
        // it is seen (Add Shape); without, where it was built.
        MeshData shapeMesh;
        BuildPrimitive(shape, settings, shapeMesh);
        double shift = 0;
        double mlo[3], mhi[3], slo[3], shi[3];
        if (besideValue && besideValue->AsBool() && mesh.Bounds(mlo, mhi) && shapeMesh.Bounds(slo, shi))
            shift = mhi[0] - slo[0] + 0.25 * (shi[0] - slo[0]);
        auto m = std::make_shared<MeshData>(mesh);
        const size_t firstVert = m->Vertices().size(), firstEdge = m->Edges().size(), firstFace = m->Faces().size();
        for (const Vertex& v : shapeMesh.Vertices()) m->AddVertex(v.co[0] + shift, v.co[1], v.co[2]);
        for (int32_t f = 0; f < static_cast<int32_t>(shapeMesh.Faces().size()); ++f) {
            std::vector<int32_t> vs;
            std::vector<float> uvs;
            for (int32_t l : shapeMesh.FaceLoops(f)) {
                const Loop& loop = shapeMesh.Loops()[l];
                vs.push_back(static_cast<int32_t>(firstVert) + loop.v);
                uvs.push_back(loop.uv[0]);
                uvs.push_back(loop.uv[1]);
            }
            m->AddFace(vs, static_cast<uint8_t>(shapeMesh.Faces()[f].flags & kContentFlags), uvs.data());
        }
        for (size_t i = firstVert; i < m->Vertices().size(); ++i) out.made.verts.push_back(m->Vertices()[i].id);
        for (size_t i = firstEdge; i < m->Edges().size(); ++i) out.made.edges.push_back(m->Edges()[i].id);
        for (size_t i = firstFace; i < m->Faces().size(); ++i) out.made.faces.push_back(m->Faces()[i].id);
        std::sort(out.made.verts.begin(), out.made.verts.end());
        std::sort(out.made.edges.begin(), out.made.edges.end());
        std::sort(out.made.faces.begin(), out.made.faces.end());
        std::string name = ShapeName(shape);
        name[0] = static_cast<char>(name[0] - 'a' + 'A');
        if (partValue) {
            PutInNewPart(*m, firstFace, name);
            SelectAddedOnly(*m, firstVert, firstEdge, firstFace);
        }
        m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
        out.edit = true;
        out.geometry = true;
        out.label = "Add " + name;
        out.replacement = std::move(m);
        out.inverse.kind = InverseRecord::Kind::WholeMesh;
        return true;
    }
    auto built = std::make_shared<MeshData>();
    built->SetNextIds(mesh.NextVertexId(), mesh.NextEdgeId(), mesh.NextFaceId());
    BuildPrimitive(shape, settings, *built);
    KeepWorn(mesh, *built);
    out.edit = true;
    out.geometry = true;
    out.shape = ShapeName(shape);
    out.settingsJson = SettingsJson(shape, settings);
    std::string name = out.shape;
    name[0] = static_cast<char>(name[0] - 'a' + 'A');
    // Add on an empty mesh is a first shape, not a replacement.
    out.label = (addValue && addValue->AsBool() ? "Add " : "Replace with ") + name;
    if (partValue) {
        PutInNewPart(*built, 0, name);
        SelectAddedOnly(*built, 0, 0, 0);
    }
    built->SetOrigin(MeshOrigin{MeshOrigin::Kind::Primitive, out.shape, out.settingsJson});
    AllIds(*built, out.made);
    out.replacement = std::move(built);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

bool RunClear(const MeshData& mesh, OpOutcome& out) {
    auto empty = std::make_shared<MeshData>();
    empty->SetNextIds(mesh.NextVertexId(), mesh.NextEdgeId(), mesh.NextFaceId());
    KeepWorn(mesh, *empty);
    out.edit = true;
    out.geometry = true;
    out.label = "Delete everything";
    out.replacement = std::move(empty);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

bool Base64(const std::string& text, std::vector<uint8_t>& out) {
    out.clear();
    out.reserve(text.size() / 4 * 3);
    uint32_t acc = 0;
    int bits = 0;
    for (unsigned char ch : text) {
        int v;
        if (ch >= 'A' && ch <= 'Z') v = ch - 'A';
        else if (ch >= 'a' && ch <= 'z') v = ch - 'a' + 26;
        else if (ch >= '0' && ch <= '9') v = ch - '0' + 52;
        else if (ch == '+' || ch == '-') v = 62;
        else if (ch == '/' || ch == '_') v = 63;
        else if (ch == '=' || ch == '\n' || ch == '\r') continue;
        else return false;
        acc = (acc << 6) | static_cast<uint32_t>(v);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back(static_cast<uint8_t>(acc >> bits));
        }
    }
    return true;
}

// { op: "import", data }: the mesh replaced by a .glb's (MeshGltf.h ReadGlb),
// `data` the file's bytes in base64, so the op is whole in itself: undo,
// redo and a replay need no file. The mesh tool turns filePath into data.
bool RunImport(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* data = op.Find("data");
    if (!data || !data->IsString() || data->AsString().empty()) {
        error = "import: needs filePath, an absolute path to a .glb";
        return false;
    }
    std::vector<uint8_t> bytes;
    if (!Base64(data->AsString(), bytes)) {
        error = "import: data is not base64";
        return false;
    }
    auto m = std::make_shared<MeshData>();
    GlbFacts facts;
    std::string why;
    if (!ReadGlb(bytes.data(), bytes.size(), mesh, *m, &facts, &why)) {
        error = "import: " + why;
        return false;
    }
    // A file with no skeleton of its own, into a wired body: the wire's.
    if (!m->GetRig()) KeepWorn(mesh, *m);
    for (const Vertex& v : m->Vertices()) out.made.verts.push_back(v.id);
    for (const Edge& e : m->Edges()) out.made.edges.push_back(e.id);
    for (const Face& f : m->Faces()) out.made.faces.push_back(f.id);
    out.edit = true;
    out.geometry = true;
    out.label = "Import " + std::to_string(facts.triangles) + (facts.triangles == 1 ? " triangle" : " triangles") +
                (facts.joints > 0 ? ", " + std::to_string(facts.joints) + (facts.joints == 1 ? " joint" : " joints") + ", " + std::to_string(facts.clips) + (facts.clips == 1 ? " clip" : " clips") : "");
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

// The faces an op names, as indices; every face when `faces` is absent.

// The angle of (y, x) in turns, -0.5 to 0.5, from + - * / and sqrt only (each
// exact to the last bit on every platform, which the library's atan2 is
// not), so both platforms lay out the same UVs. Good to about 1e-12 turns.
double DetAtan2Turns(double y, double x) {
    if (x == 0 && y == 0) return 0;
    const double ax = std::fabs(x), ay = std::fabs(y);
    // atan of t in 0..1, halved three times, then its series.
    double t = ax >= ay ? ay / ax : ax / ay;
    for (int i = 0; i < 3; ++i) t = t / (1 + std::sqrt(1 + t * t));
    const double t2 = t * t;
    double sum = 0, term = t;
    for (int k = 0; k < 12; ++k) {
        sum += term / (2 * k + 1) * (k % 2 ? -1 : 1);
        term *= t2;
    }
    double turns = sum * 8 / 6.283185307179586476925;
    if (ax < ay) turns = 0.25 - turns;
    if (x < 0) turns = 0.5 - turns;
    return y < 0 ? -turns : turns;
}

// { op: "uv", projection, faces?, size?, axis?, rect? }: the faces' UVs.
//
// box: each face takes its UVs from the side of a box it faces, as the cube
// primitive's sides do: Y up on the four walls, the top seen from above, the
// bottom from below.
// cylinder: the faces wrapped round `axis` ("x", "y" or "z", default "y"),
// which runs through the middle of the named faces' bounds: u the angle
// round it (one turn is one picture's width, left to right as seen from
// outside), v the place along it. A face that crosses the back of the turn
// stays whole: its corners run past the picture's edge, not back across it.
//
// `size` is the metres one picture spans (default 1), measured from the
// origin with the origin at the picture's centre, so a 1 m cube at the origin
// comes out as the primitive made it. `rect` [u0, v0, u1, v1] instead fits
// the named faces together into that part of the picture, edge to edge:
// what an atlas is laid out with, an island a call.
bool RunUV(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const std::string project = op.StringOr("projection", "");
    if (project != "box" && project != "cylinder") {
        error = project.empty() ? "uv: say how, { op: \"uv\", projection: \"box\" } (the projections: box, cylinder)"
                                : "uv: no projection \"" + project + "\" (the projections: box, cylinder)";
        return false;
    }
    const bool cylinder = project == "cylinder";
    const double size = op.NumberOr("size", 1.0);
    if (!std::isfinite(size) || size <= 0) {
        error = "uv: size is the metres one picture spans, above 0";
        return false;
    }
    const std::string axisName = op.StringOr("axis", "y");
    int axis = 1;
    if (op.Find("axis")) {
        if (!cylinder) {
            error = "uv: axis goes with projection: \"cylinder\"";
            return false;
        }
        if (axisName == "x") axis = 0;
        else if (axisName == "y") axis = 1;
        else if (axisName == "z") axis = 2;
        else {
            error = "uv: axis is \"x\", \"y\" or \"z\"";
            return false;
        }
    }
    double rect[4] = {0, 0, 1, 1};
    const json::Value* rectValue = op.Find("rect");
    if (rectValue) {
        if (!Numbers(rectValue, 4, rect) || !(rect[2] > rect[0]) || !(rect[3] > rect[1])) {
            error = "uv: rect is [u0, v0, u1, v1], the part of the picture the faces fill, u1 above u0 and v1 above v0";
            return false;
        }
        if (op.Find("size")) {
            error = "uv: size or rect, not both (rect fits the faces; size is metres a picture)";
            return false;
        }
    }
    std::vector<int32_t> faces;
    if (!FacesOf(op, mesh, "uv", faces, error)) return false;
    auto m = std::make_shared<MeshData>(mesh);
    // The two coordinates across a cylinder's axis: (b, a, axis) is a
    // right-handed triple, so the angle from b toward a runs left to right
    // for someone outside.
    const int ca = (axis + 2) % 3, cb = (axis + 1) % 3;
    double centre[3] = {0, 0, 0};
    if (cylinder) {
        double lo[3] = {0, 0, 0}, hi[3] = {0, 0, 0};
        bool first = true;
        for (int32_t f : faces) {
            for (int32_t l : m->FaceLoops(f)) {
                const float* co = m->Vertices()[m->Loops()[l].v].co;
                for (int k = 0; k < 3; ++k) {
                    if (first || co[k] < lo[k]) lo[k] = co[k];
                    if (first || co[k] > hi[k]) hi[k] = co[k];
                }
                first = false;
            }
        }
        centre[ca] = (lo[ca] + hi[ca]) / 2;
        centre[cb] = (lo[cb] + hi[cb]) / 2;
    }
    struct Corner { int32_t loop; double u, v; };
    std::vector<Corner> corners;
    for (int32_t f : faces) {
        const std::vector<int32_t> loops = m->FaceLoops(f);
        if (cylinder) {
            // The face's own middle says which turn its corners are on.
            double mid[3] = {0, 0, 0};
            for (int32_t l : loops) {
                const float* co = m->Vertices()[m->Loops()[l].v].co;
                for (int k = 0; k < 3; ++k) mid[k] += co[k];
            }
            const double at = DetAtan2Turns(mid[ca] / loops.size() - centre[ca], mid[cb] / loops.size() - centre[cb]);
            for (int32_t l : loops) {
                const float* co = m->Vertices()[m->Loops()[l].v].co;
                double turn = DetAtan2Turns(co[ca] - centre[ca], co[cb] - centre[cb]);
                if (turn - at > 0.5) turn -= 1;
                else if (turn - at < -0.5) turn += 1;
                corners.push_back({l, 0.5 + turn, 0.5 + co[axis] / size});
            }
            continue;
        }
        double n[3];
        m->FaceNormal(f, n);
        int a = 0;
        if (std::fabs(n[1]) > std::fabs(n[a])) a = 1;
        if (std::fabs(n[2]) > std::fabs(n[a])) a = 2;
        const bool side = n[a] >= 0;
        for (int32_t l : loops) {
            const float* co = m->Vertices()[m->Loops()[l].v].co;
            const double x = co[0] / size, y = co[1] / size, z = co[2] / size;
            double u, v;
            if (a == 0) { u = side ? -z : z; v = y; }
            else if (a == 1) { u = x; v = side ? -z : z; }
            else { u = side ? x : -x; v = y; }
            corners.push_back({l, 0.5 + u, 0.5 + v});
        }
    }
    if (rectValue) {
        double lo[2] = {corners[0].u, corners[0].v}, hi[2] = {corners[0].u, corners[0].v};
        for (const Corner& c : corners) {
            lo[0] = std::min(lo[0], c.u); hi[0] = std::max(hi[0], c.u);
            lo[1] = std::min(lo[1], c.v); hi[1] = std::max(hi[1], c.v);
        }
        // Faces with no width that way (a wall seen edge on) sit in the middle.
        for (Corner& c : corners) {
            c.u = hi[0] > lo[0] ? rect[0] + (c.u - lo[0]) / (hi[0] - lo[0]) * (rect[2] - rect[0]) : (rect[0] + rect[2]) / 2;
            c.v = hi[1] > lo[1] ? rect[1] + (c.v - lo[1]) / (hi[1] - lo[1]) * (rect[3] - rect[1]) : (rect[1] + rect[3]) / 2;
        }
    }
    for (const Corner& c : corners) m->SetLoopUV(c.loop, static_cast<float>(c.u), static_cast<float>(c.v));
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Lay out the UVs of " + std::to_string(faces.size()) + (faces.size() == 1 ? " face" : " faces");
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

// { op: "shade", smooth, faces? }: the faces drawn smooth (each corner the
// normal of the smooth faces round its vertex) or flat (the face's own).
// Every face when none are named. A hard edge is where a smooth face meets
// a flat one, or two flat ones meet.
//
// Hard edges inside smooth faces: `sharp` and `soft` (edge ids) mark and
// unmark them, and `angle` (degrees) marks every edge of the named faces
// whose two faces turn by more than it, unmarking the rest. A smooth corner
// then takes the normals only of the faces it reaches without crossing a
// hard edge (MeshDraw's BuildSurface, so the preview and the glb agree).
bool RunShade(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* smooth = op.Find("smooth");
    const json::Value* angleValue = op.Find("angle");
    std::vector<uint32_t> sharpIds, softIds;
    bool hasSharp = false, hasSoft = false;
    if (!OpIds(op, "sharp", sharpIds, hasSharp) || !OpIds(op, "soft", softIds, hasSoft)) {
        error = "shade: sharp and soft are arrays of edge ids";
        return false;
    }
    if ((smooth && !smooth->IsBool()) || (!smooth && !hasSharp && !hasSoft && !angleValue)) {
        error = "shade: say which, { op: \"shade\", smooth: true } or smooth: false; sharp: [edges], soft: [edges] or angle: degrees mark hard edges";
        return false;
    }
    double angle = 0;
    if (angleValue) {
        angle = angleValue->IsNumber() ? angleValue->AsNumber() : -1;
        if (!std::isfinite(angle) || angle < 0 || angle > 180) {
            error = "shade: angle is in degrees, 0 to 180: edges whose faces turn by more become hard";
            return false;
        }
        if (hasSharp || hasSoft) {
            error = "shade: angle or sharp and soft, not both (angle marks and unmarks every edge of the faces)";
            return false;
        }
    }
    std::vector<int32_t> faces;
    if (!FacesOf(op, mesh, "shade", faces, error)) return false;
    std::vector<int32_t> sharpEdges, softEdges;
    for (int pass = 0; pass < 2; ++pass) {
        for (uint32_t id : pass == 0 ? sharpIds : softIds) {
            const int32_t e = mesh.IndexOfEdge(id);
            if (e == kNone) {
                error = "shade: no edge " + std::to_string(id);
                return false;
            }
            (pass == 0 ? sharpEdges : softEdges).push_back(e);
        }
    }
    auto m = std::make_shared<MeshData>(mesh);
    if (smooth) {
        for (int32_t f : faces) {
            uint8_t& flags = m->MutableFaces()[static_cast<size_t>(f)].flags;
            if (smooth->AsBool()) flags |= kSmooth;
            else flags &= static_cast<uint8_t>(~kSmooth);
        }
        // Smooth or flat is an explicit re-shade: those faces' authored
        // normals (MeshNormals.h) go back to computed.
        ClearAuthoredNormals(*m, faces);
    }
    size_t marked = sharpEdges.size();
    for (int32_t e : sharpEdges) m->MutableEdges()[static_cast<size_t>(e)].flags |= kSharp;
    for (int32_t e : softEdges) m->MutableEdges()[static_cast<size_t>(e)].flags &= static_cast<uint8_t>(~kSharp);
    if (angleValue) {
        // An edge with two faces, one of them named: hard when their
        // normals are further apart than the angle.
        double sn, cs;
        DetSinCos(angle / 360.0, sn, cs);
        std::vector<uint8_t> named(mesh.Faces().size(), 0);
        for (int32_t f : faces) named[static_cast<size_t>(f)] = 1;
        marked = 0;
        for (int32_t e = 0; e < static_cast<int32_t>(mesh.Edges().size()); ++e) {
            const std::vector<int32_t> fs = mesh.EdgeFaces(e);
            if (fs.size() != 2 || (!named[static_cast<size_t>(fs[0])] && !named[static_cast<size_t>(fs[1])])) continue;
            double a[3], b[3];
            mesh.FaceNormal(fs[0], a);
            mesh.FaceNormal(fs[1], b);
            const double la = std::sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]), lb = std::sqrt(b[0] * b[0] + b[1] * b[1] + b[2] * b[2]);
            if (la < 1e-20 || lb < 1e-20) continue;
            const double dot = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb);
            uint8_t& flags = m->MutableEdges()[static_cast<size_t>(e)].flags;
            if (dot < cs - 1e-9) {
                flags |= kSharp;
                ++marked;
            } else {
                flags &= static_cast<uint8_t>(~kSharp);
            }
        }
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    std::string edgeWords;
    if (angleValue) edgeWords = Plural(marked, "edge", "edges") + " hard past " + std::to_string(static_cast<int>(angle + 0.5)) + " degrees";
    else if (hasSharp && !sharpEdges.empty()) edgeWords = Plural(marked, "edge", "edges") + " hard";
    if (hasSoft && !softEdges.empty()) edgeWords += (edgeWords.empty() ? "" : ", ") + Plural(softEdges.size(), "edge", "edges") + " soft";
    if (smooth) out.label = "Shade " + Plural(faces.size(), "face", "faces") + (smooth->AsBool() ? " smooth" : " flat") + (edgeWords.empty() ? "" : ", " + edgeWords);
    else out.label = "Shade " + (edgeWords.empty() ? std::string("no edges") : edgeWords);
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

// { op: "part", part: n, faces?: [ids] }: the faces' part (the material
// slot a face), every face when none are named.
bool RunTransform(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error) {
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, "verts", ids, present)) {
        error = "transform: verts is an array of vertex ids";
        return false;
    }
    std::vector<int32_t> indices;
    if (present) {
        for (uint32_t id : ids) {
            const int32_t i = mesh.IndexOfVertex(id);
            if (i == kNone) {
                error = "transform: no vertex " + std::to_string(id);
                return false;
            }
            indices.push_back(i);
        }
    } else {
        for (int32_t i = 0; i < static_cast<int32_t>(mesh.Vertices().size()); ++i) indices.push_back(i);
    }
    // A 4x4 column-major matrix (glTF's order); translate is the shorthand.
    double m[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    double pivot[3] = {0, 0, 0};
    const json::Value* matrix = op.Find("matrix");
    const json::Value* translate = op.Find("translate");
    if (matrix) {
        if (!Numbers(matrix, 16, m)) {
            error = "transform: matrix is 16 numbers, column-major";
            return false;
        }
    } else if (translate) {
        double t[3];
        if (!Numbers(translate, 3, t)) {
            error = "transform: translate is [x, y, z]";
            return false;
        }
        m[12] = t[0];
        m[13] = t[1];
        m[14] = t[2];
    } else {
        error = "transform: give translate or matrix";
        return false;
    }
    if (const json::Value* p = op.Find("pivot")) {
        if (!Numbers(p, 3, pivot)) {
            error = "transform: pivot is [x, y, z]";
            return false;
        }
    }
    // Symmetry: the selection's leaders move, their twins follow mirrored
    // (MeshSymmetry.h). A whole-mesh move (no verts) takes no symmetry.
    int axis = -1;
    if (!OpSymmetry(op, axis, error)) return false;
    // Soft selection (MeshShaping.h): the move spreads past the named
    // vertices, a share each by the falloff. A whole-mesh move takes none.
    SoftSelect soft;
    if (!OpSoft(op, soft, error)) return false;
    if (soft.on && present) {
        const ShapeMove plan = PlanShapeMove(mesh, indices, axis, soft);
        ApplySoftTransform(mesh, plan, axis, m, pivot, out.inverse);
        out.edit = true;
        out.geometry = true;
        const std::string tool = op.StringOr("tool", "move");
        const char* verb = tool == "rotate" ? "Rotate " : tool == "scale" ? "Scale " : "Move ";
        out.label = verb + Plural(out.inverse.indices.size(), "vertex", "vertices");
        return true;
    }
    // A move that takes a part's frame along (MeshPartFrame.h): on a copy,
    // the frames carried from where the parts are before the move, so the
    // undo step (the whole mesh) brings both back.
    if (!out.replacement && FramesMove(mesh, indices, m)) {
        auto copy = std::make_shared<MeshData>(mesh);
        CarryFrames(*copy, indices, m, pivot);
        OpOutcome moved;
        moved.replacement = copy;   // marks the copy's run, so it does not recurse
        if (!RunTransform(op, *copy, moved, error)) return false;
        if (!present && copy->Corners(CornerKind::Normal)) TurnAuthoredNormals(*copy, m);
        out.edit = true;
        out.geometry = true;
        out.label = moved.label;
        out.replacement = std::move(copy);
        out.inverse = InverseRecord{};
        out.inverse.kind = InverseRecord::Kind::WholeMesh;
        return true;
    }
    // A whole-mesh move of a mesh with authored normals (MeshNormals.h) turns
    // them too: on a copy, so the undo step (the whole mesh) brings them back.
    if (!present && mesh.Corners(CornerKind::Normal) && !out.replacement) {
        auto copy = std::make_shared<MeshData>(mesh);
        OpOutcome moved;
        moved.replacement = copy;   // marks the copy's run, so it does not recurse
        if (!RunTransform(op, *copy, moved, error)) return false;
        TurnAuthoredNormals(*copy, m);
        out.edit = true;
        out.geometry = true;
        out.label = moved.label;
        out.replacement = std::move(copy);
        out.inverse = InverseRecord{};
        out.inverse.kind = InverseRecord::Kind::WholeMesh;
        return true;
    }
    SymmetricMove sym;
    if (axis >= 0 && present) {
        sym = PlanSymmetricMove(mesh, axis, indices);
        std::vector<int32_t> moved = sym.leaders;
        for (int32_t t : sym.follower) if (t != kNone) moved.push_back(t);
        std::sort(moved.begin(), moved.end());
        moved.erase(std::unique(moved.begin(), moved.end()), moved.end());
        indices = std::move(moved);
    } else {
        axis = -1;
    }
    std::vector<char> leads;
    if (axis >= 0) {
        leads.assign(mesh.Vertices().size(), 0);
        for (int32_t v : sym.leaders) leads[static_cast<size_t>(v)] = 1;
    }
    InverseRecord& inv = out.inverse;
    inv.kind = InverseRecord::Kind::Moved;
    inv.indices = indices;
    // Some vertices, not the whole object: the mesh is no primitive any more.
    inv.oldOrigin = mesh.Origin();
    if (indices.size() < mesh.Vertices().size()) mesh.SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    inv.newOrigin = mesh.Origin();
    inv.oldCo.reserve(indices.size() * 3);
    inv.newCo.reserve(indices.size() * 3);
    auto& verts = mesh.MutableVertices();
    for (int32_t i : indices) {
        float* co = verts[i].co;
        inv.oldCo.insert(inv.oldCo.end(), {co[0], co[1], co[2]});
        if (axis >= 0 && !leads[static_cast<size_t>(i)]) continue;
        const double x = co[0] - pivot[0], y = co[1] - pivot[1], z = co[2] - pivot[2];
        const double nx = m[0] * x + m[4] * y + m[8] * z + m[12] + pivot[0];
        const double ny = m[1] * x + m[5] * y + m[9] * z + m[13] + pivot[1];
        const double nz = m[2] * x + m[6] * y + m[10] * z + m[14] + pivot[2];
        co[0] = static_cast<float>(nx);
        co[1] = static_cast<float>(ny);
        co[2] = static_cast<float>(nz);
    }
    if (axis >= 0) FollowMirrored(verts, axis, sym);
    for (int32_t i : indices) {
        const float* co = verts[i].co;
        inv.newCo.insert(inv.newCo.end(), {co[0], co[1], co[2]});
    }
    out.edit = true;
    out.geometry = true;
    // The editor's gizmo names its tool, for the undo label.
    const std::string tool = op.StringOr("tool", "move");
    const char* verb = tool == "rotate" ? "Rotate " : tool == "scale" ? "Scale " : "Move ";
    out.label = verb + Plural(indices.size(), "vertex", "vertices");
    return true;
}

// One kind's selector: ids, "all", or (edges) { "loop": id or [ids] } and
// { "ring": .. }. Indices, ascending.
bool Selector(const json::Value& op, const char* key, SelectKind kind, const MeshData& mesh, std::vector<int32_t>& out, bool& present,
              std::string& error) {
    present = false;
    const json::Value* a = op.Find(key);
    if (!a) return true;
    present = true;
    const size_t n = kind == SelectKind::Vert ? mesh.Vertices().size() : kind == SelectKind::Edge ? mesh.Edges().size() : mesh.Faces().size();
    auto indexOf = [&](uint32_t id) {
        return kind == SelectKind::Vert ? mesh.IndexOfVertex(id) : kind == SelectKind::Edge ? mesh.IndexOfEdge(id) : mesh.IndexOfFace(id);
    };
    const char* word = kind == SelectKind::Vert ? "vertex " : kind == SelectKind::Edge ? "edge " : "face ";
    if (a->IsString() && a->AsString() == "all") {
        // All that can be seen and edited: a hidden or locked part's elements stay out.
        const auto hidden = [&](size_t i) {
            const uint8_t flags = kind == SelectKind::Vert ? mesh.Vertices()[i].flags : kind == SelectKind::Edge ? mesh.Edges()[i].flags : mesh.Faces()[i].flags;
            return (flags & kUntouchable) != 0;
        };
        for (size_t i = 0; i < n; ++i) if (!hidden(i)) out.push_back(static_cast<int32_t>(i));
        return true;
    }
    if (a->IsObject()) {
        const bool loop = a->Find("loop") != nullptr, ring = a->Find("ring") != nullptr;
        if (kind != SelectKind::Edge || loop == ring) {
            error = std::string("select: ") + key + " is an array of ids or \"all\"" + (kind == SelectKind::Edge ? ", or { \"loop\": id } or { \"ring\": id }" : "");
            return false;
        }
        const json::Value* by = a->Find(loop ? "loop" : "ring");
        std::vector<uint32_t> ids;
        auto idOf = [&](const json::Value& v) {
            const double d = v.IsNumber() ? v.AsNumber() : 0;
            if (!(d >= 1 && d <= 4294967295.0) || std::floor(d) != d) return false;
            ids.push_back(static_cast<uint32_t>(d));
            return true;
        };
        bool ok = by->IsNumber() ? idOf(*by) : by->IsArray();
        if (ok && by->IsArray()) for (const json::Value& v : by->AsArray()) ok = ok && idOf(v);
        if (!ok || ids.empty()) {
            error = std::string("select: ") + (loop ? "loop" : "ring") + " is an edge id or an array of them";
            return false;
        }
        std::vector<uint8_t> mark(n, 0);
        for (uint32_t id : ids) {
            const int32_t i = indexOf(id);
            if (i == kNone) { error = "select: no edge " + std::to_string(id); return false; }
            for (int32_t e : loop ? EdgeLoop(mesh, i) : EdgeRing(mesh, i)) mark[static_cast<size_t>(e)] = 1;
        }
        for (size_t i = 0; i < n; ++i) if (mark[i]) out.push_back(static_cast<int32_t>(i));
        return true;
    }
    std::vector<uint32_t> ids;
    bool any = false;
    if (!OpIds(op, key, ids, any)) {
        error = "select: verts, edges and faces are arrays of ids, or \"all\"";
        return false;
    }
    for (uint32_t id : ids) {
        const int32_t i = indexOf(id);
        if (i == kNone) { error = std::string("select: no ") + word + std::to_string(id); return false; }
        out.push_back(i);
    }
    return true;
}

bool KindOfWord(const std::string& w, SelectKind& kind) {
    if (w == "verts") kind = SelectKind::Vert;
    else if (w == "edges") kind = SelectKind::Edge;
    else if (w == "faces") kind = SelectKind::Face;
    else return false;
    return true;
}

void ClearSelection(MeshData& mesh) {
    for (Vertex& v : mesh.MutableVertices()) v.flags &= static_cast<uint8_t>(~kSelected);
    for (Edge& e : mesh.MutableEdges()) e.flags &= static_cast<uint8_t>(~kSelected);
    for (Face& f : mesh.MutableFaces()) f.flags &= static_cast<uint8_t>(~kSelected);
}

bool RunSelect(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error) {
    out.edit = false;
    out.geometry = false;
    out.label = "Select";
    // Grow, shrink, linked and invert: the kind's selection now, changed.
    static const char* const kDerived[] = {"grow", "shrink", "linked", "invert"};
    for (const char* by : kDerived) {
        const json::Value* w = op.Find(by);
        if (!w) continue;
        SelectKind kind;
        if (!w->IsString() || !KindOfWord(w->AsString(), kind)) {
            error = std::string("select: ") + by + " is \"verts\", \"edges\" or \"faces\"";
            return false;
        }
        for (const char* other : {"verts", "edges", "faces", "mode"}) {
            if (op.Find(other)) { error = std::string("select: ") + by + " stands alone (no ids, no mode)"; return false; }
        }
        for (const char* other : kDerived) {
            if (other != by && op.Find(other)) { error = "select: one of grow, shrink, linked, invert at a time"; return false; }
        }
        std::vector<uint8_t> sel = SelectedMark(mesh, kind);
        const std::string b = by;
        if (b == "grow") sel = GrowSelection(mesh, kind, sel);
        else if (b == "shrink") sel = ShrinkSelection(mesh, kind, sel);
        else if (b == "linked") sel = LinkedSelection(mesh, kind, sel);
        else for (uint8_t& s : sel) s = s ? 0 : 1;
        ClearSelection(mesh);
        for (size_t i = 0; i < sel.size(); ++i) {
            if (!sel[i]) continue;
            uint8_t& flags = kind == SelectKind::Vert ? mesh.MutableVertices()[i].flags : kind == SelectKind::Edge ? mesh.MutableEdges()[i].flags : mesh.MutableFaces()[i].flags;
            flags |= kSelected;
        }
        return true;
    }
    // Unpaired: the vertices or faces with no mirror twin across an axis's
    // plane (where the two sides differ), the selection set to them.
    if (const json::Value* w = op.Find("unpaired")) {
        SelectKind kind;
        if (!w->IsString() || !KindOfWord(w->AsString(), kind) || kind == SelectKind::Edge) {
            error = "select: unpaired is \"verts\" or \"faces\"";
            return false;
        }
        const int axis = SymmetryAxisOf(op.StringOr("axis", "x"));
        if (axis < 0) {
            error = "select: axis is \"x\", \"y\" or \"z\"";
            return false;
        }
        double tolerance = 0;
        if (!OpTolerance(op, "select", mesh, tolerance, error)) return false;
        const Unpaired found = FindUnpaired(mesh, axis, tolerance);
        ClearSelection(mesh);
        if (kind == SelectKind::Vert) {
            for (int32_t v : found.verts) mesh.MutableVertices()[static_cast<size_t>(v)].flags |= kSelected;
        } else {
            for (int32_t f : found.faces) mesh.MutableFaces()[static_cast<size_t>(f)].flags |= kSelected;
        }
        // unpaired: places (vertices) or faces; near: places off by a hair.
        char tol[32];
        std::snprintf(tol, sizeof tol, "%.6g", found.tolerance);
        out.factsJson = "\"unpaired\":" + std::to_string(kind == SelectKind::Vert ? found.places : found.faces.size()) +
                        ",\"near\":" + std::to_string(found.nearPlaces) + ",\"tolerance\":" + tol;
        return true;
    }
    const std::string mode = op.StringOr("mode", "set");
    if (mode != "set" && mode != "add" && mode != "remove") {
        error = "select: mode is set, add or remove";
        return false;
    }
    std::vector<int32_t> vi, ei, fi;
    bool pv = false, pe = false, pf = false;
    if (!Selector(op, "verts", SelectKind::Vert, mesh, vi, pv, error) || !Selector(op, "edges", SelectKind::Edge, mesh, ei, pe, error) ||
        !Selector(op, "faces", SelectKind::Face, mesh, fi, pf, error)) {
        return false;
    }
    // parts: [numbers]: those parts' faces.
    if (const json::Value* parts = op.Find("parts")) {
        std::vector<char> want(65536, 0);
        bool ok = parts->IsArray();
        if (ok) {
            for (const json::Value& v : parts->AsArray()) {
                const double d = v.IsNumber() ? v.AsNumber() : -1;
                ok = ok && d >= 0 && d <= 65535 && std::floor(d) == d;
                if (ok) want[static_cast<size_t>(d)] = 1;
            }
        }
        if (!ok) {
            error = "select: parts is an array of part numbers";
            return false;
        }
        for (size_t f = 0; f < mesh.Faces().size(); ++f) if (want[mesh.Faces()[f].material]) fi.push_back(static_cast<int32_t>(f));
    }
    if (mode == "set") ClearSelection(mesh);
    // A hidden or locked part's elements are never selected.
    auto apply = [&](uint8_t& flags) {
        if (mode == "remove" || (flags & kUntouchable)) flags &= static_cast<uint8_t>(~kSelected);
        else flags |= kSelected;
    };
    for (int32_t i : vi) apply(mesh.MutableVertices()[i].flags);
    for (int32_t i : ei) apply(mesh.MutableEdges()[i].flags);
    for (int32_t i : fi) apply(mesh.MutableFaces()[i].flags);
    return true;
}

void IdArray(std::string& s, const std::vector<uint32_t>& ids) {
    s += '[';
    for (size_t i = 0; i < ids.size(); ++i) {
        if (i) s += ',';
        s += std::to_string(ids[i]);
    }
    s += ']';
}

} // namespace

bool RunOp(const json::Value& op, MeshData& mesh, OpOutcome& out, std::string& error) {
    if (!op.IsObject()) {
        error = "an op is an object with an \"op\" name";
        return false;
    }
    out = OpOutcome{};
    out.op = op.StringOr("op", "");
    if (out.op == "primitive") return RunPrimitive(op, mesh, out, error);
    if (out.op == "clear") return RunClear(mesh, out);
    if (out.op == "bodyPart") return RunPartOp(op, mesh, out, error);
    if (out.op == "transform") return RunTransform(op, mesh, out, error);
    if (out.op == "select") return RunSelect(op, mesh, out, error);
    if (out.op == "uv") return RunUV(op, mesh, out, error);
    if (out.op == "pack") return RunPack(op, mesh, out, error);
    if (out.op == "seam") {
        // With symmetry, the other half's seams too.
        int axis = -1;
        if (!OpSymmetry(op, axis, error)) return false;
        if (axis < 0) return RunSeam(op, mesh, out, error);
        if (!RunSymmetricModeling(op, mesh, axis, RunSeam, out, error)) return false;
        out.op = "seam";
        return true;
    }
    if (out.op == "unwrap") return RunUnwrap(op, mesh, out, error);
    if (out.op == "uvTransform") return RunUVTransform(op, mesh, out, error);
    if (out.op == "uvFlip") return RunUVFlip(op, mesh, out, error);
    if (out.op == "shade") {
        // With symmetry, the hard edges and faces of the other half too.
        int axis = -1;
        if (!OpSymmetry(op, axis, error)) return false;
        if (axis < 0) return RunShade(op, mesh, out, error);
        if (!RunSymmetricModeling(op, mesh, axis, RunShade, out, error)) return false;
        out.op = "shade";
        return true;
    }
    if (out.op == "normals") return RunNormals(op, mesh, out, error);
    if (out.op == "part") return RunPart(op, mesh, out, error);
    if (out.op == "parts") return RunParts(op, mesh, out, error);
    if (out.op == "splitAtLoops") return RunSplitAtLoops(op, mesh, out, error);
    if (out.op == "slots") return RunSlots(op, mesh, out, error);
    if (out.op == "shell") return RunShell(op, mesh, out, error);
    if (out.op == "import") return RunImport(op, mesh, out, error);
    if (IsBuildingOp(out.op)) return RunBuildingOp(op, mesh, out, error);
    if (IsRigOp(out.op)) return RunRigOp(op, mesh, out, error);
    if (IsJointOp(out.op)) return RunJointOp(op, mesh, out, error);
    if (anim::IsPoseOp(out.op)) return anim::RunPoseOp(op, mesh, out, error);
    if (anim::IsKeyOp(out.op)) return anim::RunKeyOp(op, mesh, out, error);
    if (anim::IsClipEditOp(out.op)) return anim::RunClipEditOp(op, mesh, out, error);
    if (out.op == "bind") return RunBindOp(op, mesh, out, error);
    if (out.op == "bindParts") return RunBindPartsOp(op, mesh, out, error);
    if (out.op == "partFrame") return RunPartFrameOp(op, mesh, out, error);
    if (out.op == "markSocket") return RunMarkSocket(op, mesh, out, error);
    if (out.op == "attachPart") return RunAttachPart(op, mesh, out, error);
    if (out.op == "applyFrame") return RunApplyFrameOp(op, mesh, out, error);
    if (out.op == "paintWeights") return RunPaintWeights(op, mesh, out, error);
    if (IsConformOp(out.op)) return RunConformOp(op, mesh, out, error);
    if (IsCheckBodyOp(out.op)) return RunCheckBodyOp(op, mesh, out, error);
    if (out.op == "join") {
        const json::Value* data = op.Find("data");
        // A piece named by `from` (a Mesh node, a mesh or a snapshot handle,
        // as attachPart's part) is read where it is: a part node's own join.
        const json::Value* from = op.Find("from");
        if (!data && from && from->IsString() && !from->AsString().empty()) {
            const std::shared_ptr<const MeshData> found = FindPartSource(from->AsString());
            if (!found) {
                error = "join: from (" + from->AsString() + ") names no mesh: a Mesh node, an editable mesh or a snapshot handle";
                return false;
            }
            return JoinMesh(op, mesh, *found, out, error);
        }
        std::vector<uint8_t> piece;
        if (!data || !data->IsString() || data->AsString().empty() || !Base64(data->AsString(), piece)) {
            error = "join: needs from, the id of the Mesh node whose mesh is the piece";
            return false;
        }
        return RunJoin(op, mesh, piece, out, error);
    }
    if (out.op == "mirror") {
        if (!RunMirror(op, mesh, out, error)) return false;
        out.op = "mirror";
        return true;
    }
    if (out.op == "snapSymmetry") return RunSnapSymmetry(op, mesh, out, error);
    if (out.op == "symmetrize") {
        if (!RunSymmetrize(op, mesh, out, error)) return false;
        out.op = "symmetrize";
        return true;
    }
    // The shaping ops move vertices in place: their undo is the moved ones.
    if (IsShapingOp(out.op)) return RunShapingOpInPlace(op, mesh, out, error);
    if (IsModifyOp(out.op)) return RunModifyOp(op, mesh, out, error);
    if (IsModelingOp(out.op)) {
        if (!RunModelingOp(op, mesh, out, error)) return false;
        out.op = op.StringOr("op", "");
        return true;
    }
    error = out.op.empty() ? "an op needs an \"op\" name" : "no op \"" + out.op + "\" (the ops: primitive, bodyPart, transform, clear, select, uv, pack, seam, unwrap, uvTransform, shade, normals, part, import, build, loft, weights, paintWeights, attribute, skeleton, clip, join, shell, extrude, inset, bevel, loopCut, merge, bridge, dissolve, delete, mirror, symmetrize, snapSymmetry, checkBody, shrinkFatten, smooth, relax, vertexSlide)";
    return false;
}

std::string OutcomeJson(const OpOutcome& o) {
    std::string s = "{\"op\":\"" + o.op + "\",\"label\":\"" + o.label + "\",\"made\":{\"verts\":";
    IdArray(s, o.made.verts);
    s += ",\"edges\":";
    IdArray(s, o.made.edges);
    s += ",\"faces\":";
    IdArray(s, o.made.faces);
    s += "}";
    if (!o.shape.empty()) s += ",\"shape\":\"" + o.shape + "\",\"settings\":" + o.settingsJson;
    if (!o.factsJson.empty()) s += "," + o.factsJson;
    s += "}";
    return s;
}

} // namespace magerie::mesh
