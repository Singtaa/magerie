#include "mesh/MeshJoin.h"
#include "mesh/MeshNormals.h"

#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshFormat.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshParts.h"
#include "mesh/MeshRig.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh {

namespace {

bool Numbers(const json::Value* v, size_t n, double* out) {
    if (!v || !v->IsArray() || v->AsArray().size() != n) return false;
    for (size_t i = 0; i < n; ++i) {
        const json::Value& c = v->AsArray()[i];
        if (!c.IsNumber() || !std::isfinite(c.AsNumber())) return false;
        out[i] = c.AsNumber();
    }
    return true;
}

} // namespace

bool RunJoin(const json::Value& op, const MeshData& mesh, const std::vector<uint8_t>& piece, OpOutcome& out, std::string& error) {
    MeshData src;
    std::string why;
    if (!Deserialize(piece.data(), piece.size(), src, &why)) {
        error = "join: the piece is " + why;
        return false;
    }
    return JoinMesh(op, mesh, src, out, error);
}

bool JoinMesh(const json::Value& op, const MeshData& mesh, const MeshData& src, OpOutcome& out, std::string& error) {
    if (src.Vertices().empty()) {
        error = "join: the piece is an empty mesh";
        return false;
    }
    double scale = 1, turn[4] = {0, 0, 0, 1}, at[3] = {0, 0, 0};
    if (const json::Value* s = op.Find("scale")) {
        if (!s->IsNumber() || !std::isfinite(s->AsNumber()) || !(s->AsNumber() > 0)) {
            error = "join: scale is a number above 0";
            return false;
        }
        scale = s->AsNumber();
    }
    if (op.Find("turn")) {
        const bool ok = Numbers(op.Find("turn"), 4, turn);
        const double length = ok ? std::sqrt(turn[0] * turn[0] + turn[1] * turn[1] + turn[2] * turn[2] + turn[3] * turn[3]) : 0;
        if (!(length > 1e-9)) {
            error = "join: turn is a rotation, [x, y, z, w]";
            return false;
        }
        for (double& c : turn) c /= length;
    }
    if (op.Find("at") && !Numbers(op.Find("at"), 3, at)) {
        error = "join: at is [x, y, z]";
        return false;
    }
    if (const json::Value* mounts = op.Find("mounts")) {
        if (!mounts->IsObject()) {
            error = "join: mounts is { name: { at?, turn? } }";
            return false;
        }
        // The piece's first plug a mount is named for says how it is held.
        const json::Value* mount = nullptr;
        for (const MeshSocket& plug : src.Sockets()) {
            if (plug.kind != SocketKind::Plug) continue;
            if ((mount = mounts->Find(plug.name)) != nullptr) break;
        }
        if (mount) {
            const json::Value* t = mount->IsObject() ? mount->Find("turn") : nullptr;
            const json::Value* a = mount->IsObject() ? mount->Find("at") : nullptr;
            double mt[4] = {0, 0, 0, 1}, ma[3] = {0, 0, 0};
            const double ml = t && Numbers(t, 4, mt) ? std::sqrt(mt[0] * mt[0] + mt[1] * mt[1] + mt[2] * mt[2] + mt[3] * mt[3]) : (t ? 0 : 1);
            if (!mount->IsObject() || !(ml > 1e-9) || (a && !Numbers(a, 3, ma))) {
                error = "join: a mount is { at?: [x, y, z], turn?: [x, y, z, w] }";
                return false;
            }
            for (int k = 0; k < 4; ++k) turn[k] = mt[k] / ml;
            for (int k = 0; k < 3; ++k) at[k] = ma[k];
        }
    }
    const json::Value* part = op.Find("part");
    if (part && !(part->IsString() && part->AsString() == "new")) {
        error = "join: part is \"new\": the piece in new submeshes, each named after its own, and the selection";
        return false;
    }
    const json::Value* slotsKey = op.Find("slots");
    if (slotsKey && !slotsKey->IsBool()) {
        error = "join: slots is true or false";
        return false;
    }
    const bool carrySlots = slotsKey && slotsKey->AsBool();
    if (carrySlots && part) {
        error = "join: slots and part \"new\" are two ways to take the piece's submeshes; give one";
        return false;
    }

    const Rig* rig = mesh.GetRig();
    if (rig && rig->joints.empty()) rig = nullptr;
    int32_t carried = -1;
    if (const json::Value* joint = op.Find("joint")) {
        if (!rig) {
            error = "join: joint names a joint, and this mesh has no skeleton yet ({ op: \"skeleton\", joints: [..] } first)";
            return false;
        }
        if (joint->IsString()) {
            carried = rig->JointIndex(joint->AsString());
        } else if (joint->IsNumber() && joint->AsNumber() >= 0 && joint->AsNumber() < static_cast<double>(rig->joints.size()) && std::floor(joint->AsNumber()) == joint->AsNumber()) {
            carried = static_cast<int32_t>(joint->AsNumber());
        }
        if (carried == -1) {
            error = "join: joint is one of the skeleton's joints, by name or index";
            return false;
        }
        for (int k = 0; k < 3; ++k) at[k] += rig->joints[static_cast<size_t>(carried)].at[k];
    }
    // The piece's own joints, by name, as this skeleton's.
    std::vector<int32_t> jointOf;
    const Rig* srcRig = src.GetRig();
    if (carried == -1 && src.HasWeights() && srcRig && !srcRig->joints.empty()) {
        if (!rig) {
            error = "join: the piece has weights on a skeleton, and this mesh has none: give this mesh the skeleton first, or carry the piece on one joint";
            return false;
        }
        jointOf.resize(srcRig->joints.size(), -1);
        for (size_t j = 0; j < srcRig->joints.size(); ++j) jointOf[j] = rig->JointIndex(srcRig->joints[j].name);
    }

    auto m = std::make_shared<MeshData>(mesh);
    const size_t firstVert = m->Vertices().size(), firstEdge = m->Edges().size(), firstFace = m->Faces().size();
    // With slots, the piece's named submeshes come with their slots, as an
    // attached part's do (MeshParts.h CarryParts).
    std::unordered_map<uint16_t, uint16_t> partOf;
    if (carrySlots && !CarryParts(src, *m, partOf, "join", error)) return false;
    const double x = turn[0], y = turn[1], z = turn[2], w = turn[3];
    const double r[9] = {1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
                         2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
                         2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)};
    std::vector<int32_t> indexOf(src.Vertices().size());
    for (size_t i = 0; i < src.Vertices().size(); ++i) {
        const Vertex& v = src.Vertices()[i];
        const double p[3] = {v.co[0] * scale, v.co[1] * scale, v.co[2] * scale};
        const int32_t made = m->AddVertex(r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + at[0], r[3] * p[0] + r[4] * p[1] + r[5] * p[2] + at[1],
                                          r[6] * p[0] + r[7] * p[1] + r[8] * p[2] + at[2]);
        indexOf[i] = made;
        out.made.verts.push_back(m->Vertices()[static_cast<size_t>(made)].id);
        if (carried != -1) {
            m->SetWeights(made, NormalisedWeights({{static_cast<uint16_t>(carried), 1.0}}));
        } else if (src.HasWeights()) {
            const VertexWeights& from = src.Weights()[i];
            std::vector<std::pair<uint16_t, double>> pairs;
            for (int k = 0; k < 4; ++k) {
                if (!(from.weight[k] > 0)) continue;
                int32_t joint = from.joint[k];
                if (!jointOf.empty()) {
                    joint = joint < static_cast<int32_t>(jointOf.size()) ? jointOf[static_cast<size_t>(joint)] : -1;
                    if (joint == -1) {
                        const std::string name = from.joint[k] < srcRig->joints.size() ? srcRig->joints[from.joint[k]].name : std::to_string(from.joint[k]);
                        error = "join: the piece is weighted to the joint " + name + ", and this mesh's skeleton has no joint of that name";
                        return false;
                    }
                } else if (rig && joint >= static_cast<int32_t>(rig->joints.size())) {
                    error = "join: the piece is weighted to joint " + std::to_string(joint) + ", and this mesh's skeleton has " + std::to_string(rig->joints.size());
                    return false;
                }
                pairs.emplace_back(static_cast<uint16_t>(joint), from.weight[k]);
            }
            if (!pairs.empty()) m->SetWeights(made, NormalisedWeights(std::move(pairs)));
        }
        for (const FloatLayer& layer : src.FloatLayers()) m->SetFloat(layer.name, made, layer.values[i]);
    }
    for (size_t fi = 0; fi < src.Faces().size(); ++fi) {
        const Face& f = src.Faces()[fi];
        std::vector<int32_t> verts;
        std::vector<float> uvs;
        for (int32_t l : src.FaceLoops(static_cast<int32_t>(fi))) {
            verts.push_back(indexOf[static_cast<size_t>(src.Loops()[l].v)]);
            uvs.push_back(src.Loops()[l].uv[0]);
            uvs.push_back(src.Loops()[l].uv[1]);
        }
        const int32_t made = m->AddFace(verts, static_cast<uint8_t>(f.flags & ~kSelected), uvs.data());
        if (made == kNone) {
            error = "join: the piece has a face this mesh cannot hold";
            return false;
        }
        const auto renumbered = partOf.find(f.material);
        m->MutableFaces()[static_cast<size_t>(made)].material = renumbered == partOf.end() ? f.material : renumbered->second;
        out.made.faces.push_back(m->Faces()[static_cast<size_t>(made)].id);
        // The piece's corner layers (MeshData CornerLayer), its normals turned
        // as the piece is.
        const std::vector<int32_t> srcLoops = src.FaceLoops(static_cast<int32_t>(fi)), madeLoops = m->FaceLoops(made);
        for (const CornerLayer& layer : src.CornerLayers()) {
            const size_t comps = static_cast<size_t>(CornerComponents(layer.kind));
            CornerLayer& into = m->EnsureCorners(layer.kind);
            for (size_t k = 0; k < srcLoops.size() && k < madeLoops.size(); ++k) {
                float* dst = &into.values[static_cast<size_t>(madeLoops[k]) * comps];
                for (size_t c = 0; c < comps; ++c) dst[c] = layer.values[static_cast<size_t>(srcLoops[k]) * comps + c];
                if (layer.kind == CornerKind::Normal) RotateNormal(r, dst);
            }
        }
    }
    // Every edge of the piece, the loose ones too, with its marks.
    for (const Edge& e : src.Edges()) {
        const int32_t made = m->EnsureEdge(indexOf[static_cast<size_t>(e.v[0])], indexOf[static_cast<size_t>(e.v[1])]);
        Edge& edge = m->MutableEdges()[static_cast<size_t>(made)];
        edge.flags = static_cast<uint8_t>(e.flags & ~kSelected);
        edge.crease = e.crease;
        out.made.edges.push_back(edge.id);
    }
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    const size_t faces = out.made.faces.size();
    out.edit = true;
    out.geometry = true;
    out.label = "Join a piece of " + std::to_string(faces) + (faces == 1 ? " face" : " faces") +
                (carried != -1 ? " on " + rig->joints[static_cast<size_t>(carried)].name : "");
    if (part) {
        // Paste (Cmd+V): a thing of its own, the selection alone.
        PutCopiesInNewParts(*m, firstFace, src);
        SelectAddedOnly(*m, firstVert, firstEdge, firstFace);
        std::vector<uint16_t> made;
        for (size_t i = firstFace; i < m->Faces().size(); ++i)
            if (std::find(made.begin(), made.end(), m->Faces()[i].material) == made.end()) made.push_back(m->Faces()[i].material);
        const MeshPart* one = made.size() == 1 ? m->FindPart(made[0]) : nullptr;
        out.label = one ? "Paste " + one->name : "Paste " + std::to_string(made.size()) + " parts";
    }
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

bool SelectedPiece(const MeshData& m, MeshData& piece) {
    std::vector<int32_t> indexOf(m.Vertices().size(), kNone);
    std::vector<char> partUsed(65536, 0);
    for (int32_t fi = 0; fi < static_cast<int32_t>(m.Faces().size()); ++fi) {
        const Face& f = m.Faces()[static_cast<size_t>(fi)];
        if (!(f.flags & kSelected) || (f.flags & kHidden)) continue;
        std::vector<int32_t> verts;
        std::vector<float> uvs;
        const std::vector<int32_t> loops = m.FaceLoops(fi);
        for (int32_t l : loops) {
            const int32_t v = m.Loops()[static_cast<size_t>(l)].v;
            int32_t& made = indexOf[static_cast<size_t>(v)];
            if (made == kNone) {
                const float* co = m.Vertices()[static_cast<size_t>(v)].co;
                made = piece.AddVertex(co[0], co[1], co[2]);
                for (const FloatLayer& layer : m.FloatLayers()) piece.SetFloat(layer.name, made, layer.values[static_cast<size_t>(v)]);
            }
            verts.push_back(made);
            uvs.push_back(m.Loops()[static_cast<size_t>(l)].uv[0]);
            uvs.push_back(m.Loops()[static_cast<size_t>(l)].uv[1]);
        }
        const int32_t face = piece.AddFace(verts, static_cast<uint8_t>(f.flags & kContentFlags), uvs.data());
        if (face == kNone) continue;
        piece.MutableFaces()[static_cast<size_t>(face)].material = f.material;
        partUsed[f.material] = 1;
        const std::vector<int32_t> madeLoops = piece.FaceLoops(face);
        for (const CornerLayer& layer : m.CornerLayers()) {
            const size_t comps = static_cast<size_t>(CornerComponents(layer.kind));
            CornerLayer& into = piece.EnsureCorners(layer.kind);
            for (size_t k = 0; k < loops.size() && k < madeLoops.size(); ++k)
                for (size_t c = 0; c < comps; ++c)
                    into.values[static_cast<size_t>(madeLoops[k]) * comps + c] = layer.values[static_cast<size_t>(loops[k]) * comps + c];
        }
    }
    if (piece.Faces().empty()) return false;
    // The edges' marks (hard, seam, crease) where both ends came.
    for (const Edge& e : m.Edges()) {
        const int32_t a = indexOf[static_cast<size_t>(e.v[0])], b = indexOf[static_cast<size_t>(e.v[1])];
        if (a == kNone || b == kNone) continue;
        const int32_t made = piece.FindEdge(a, b);
        if (made == kNone) continue;
        Edge& edge = piece.MutableEdges()[static_cast<size_t>(made)];
        edge.flags = static_cast<uint8_t>(e.flags & kContentFlags);
        edge.crease = e.crease;
    }
    std::vector<MeshPart> parts;
    for (const MeshPart& p : m.Parts()) if (partUsed[p.part]) parts.push_back(p);
    piece.SetSlots(m.Slots());
    piece.SetParts(std::move(parts));
    return true;
}

namespace {

/** The submeshes a piece brings: one entry for each part number its faces
 *  or its table use (count of them from 0), numbered from `base`, each with
 *  its slot mapped, under a folder named as the piece unless it has one. */
void AddPieceParts(const MeshData& src, uint32_t base, uint32_t count, const std::vector<uint8_t>& slotOf, const std::string& name, std::vector<MeshPart>& parts) {
    for (const MeshPart& own : src.Parts()) {
        MeshPart p = own;
        p.part = static_cast<uint16_t>(base + own.part);
        if (p.group.empty()) p.group = name;
        p.slot = p.slot < slotOf.size() ? slotOf[p.slot] : 0;
        parts.push_back(std::move(p));
    }
    for (uint32_t k = 0; k < count; ++k) {
        if (src.FindPart(static_cast<uint16_t>(k))) continue;
        MeshPart p;
        p.part = static_cast<uint16_t>(base + k);
        p.name = count == 1 ? name : name + " " + std::to_string(k + 1);
        p.group = name;
        p.slot = slotOf.empty() ? 0 : slotOf[0];
        parts.push_back(std::move(p));
    }
}

/** How many part numbers a mesh uses, from 0: its faces' and its table's. */
uint32_t PartCount(const MeshData& m) {
    uint32_t count = 1;
    for (const Face& f : m.Faces()) count = std::max<uint32_t>(count, f.material + 1u);
    for (const MeshPart& p : m.Parts()) count = std::max<uint32_t>(count, p.part + 1u);
    return count;
}

} // namespace

bool MergeMeshes(const std::vector<MergePiece>& pieces, MergeResult& result, std::string& error) {
    if (pieces.empty() || !pieces[0].mesh) {
        error = "merge: no meshes";
        return false;
    }
    auto m = std::make_shared<MeshData>(*pieces[0].mesh);
    // Each slot's picture, so two slots alike but for their picture stay two.
    std::vector<std::string> pictures(m->Slots().size());
    for (size_t s = 0; s < pictures.size() && s < pieces[0].pictures.size(); ++s) pictures[s] = pieces[0].pictures[s];
    result.slotOf.assign(pieces.size(), {});
    for (size_t s = 0; s < m->Slots().size(); ++s) result.slotOf[0].push_back(static_cast<uint8_t>(s));
    // The first piece's submeshes in its folder too, so each piece reads alike.
    if (pieces.size() > 1) {
        std::vector<MeshPart> parts;
        AddPieceParts(*pieces[0].mesh, 0, PartCount(*pieces[0].mesh), result.slotOf[0], pieces[0].name, parts);
        m->SetParts(std::move(parts));
    }
    const json::Value join = json::Value::MakeObject({});
    for (size_t i = 1; i < pieces.size(); ++i) {
        const MeshData& src = *pieces[i].mesh;
        const std::string& name = pieces[i].name;
        // Its slots: one alike with the same picture is shared, else added.
        std::vector<MaterialSlot> slots = m->Slots();
        std::vector<uint8_t>& slotOf = result.slotOf[i];
        for (size_t s = 0; s < src.Slots().size(); ++s) {
            const std::string picture = s < pieces[i].pictures.size() ? pieces[i].pictures[s] : std::string();
            size_t at = slots.size();
            for (size_t j = 0; j < slots.size(); ++j) {
                if (slots[j] == src.Slots()[s] && pictures[j] == picture) { at = j; break; }
            }
            if (at == slots.size()) {
                if (slots.size() >= kMaxSlots) {
                    error = "These meshes use more than " + std::to_string(kMaxSlots) + " materials between them, so " + name +
                            " does not fit. Give the meshes fewer materials, or let them share one.";
                    return false;
                }
                slots.push_back(src.Slots()[s]);
                pictures.push_back(picture);
            }
            slotOf.push_back(static_cast<uint8_t>(at));
        }
        // Its submeshes after this mesh's last, each under a folder named as it.
        const uint32_t base = PartCount(*m), count = PartCount(src);
        if (base + count > 0xFFFFu) {
            error = "These meshes have too many submeshes between them to make one mesh";
            return false;
        }
        const size_t facesBefore = m->Faces().size();
        OpOutcome joined;
        std::string why;
        if (!JoinMesh(join, *m, src, joined, why)) {
            error = name + ": " + (why.rfind("join: ", 0) == 0 ? why.substr(6) : why);
            return false;
        }
        m = joined.replacement;
        for (size_t f = facesBefore; f < m->Faces().size(); ++f) m->MutableFaces()[f].material = static_cast<uint16_t>(base + m->Faces()[f].material);
        std::vector<MeshPart> parts = m->Parts();
        AddPieceParts(src, base, count, slotOf, name, parts);
        m->SetParts(std::move(parts));
        m->SetSlots(std::move(slots));
    }
    result.mesh = std::move(m);
    return true;
}

} // namespace magerie::mesh
