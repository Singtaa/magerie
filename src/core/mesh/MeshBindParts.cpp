#include "mesh/MeshBindParts.h"
#include "json/Json.h"
#include "mesh/MeshData.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshRig.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <map>
#include <vector>

namespace magerie::mesh {

namespace {

struct Box {
    double lo[3] = {std::numeric_limits<double>::max(), std::numeric_limits<double>::max(), std::numeric_limits<double>::max()};
    double hi[3] = {-std::numeric_limits<double>::max(), -std::numeric_limits<double>::max(), -std::numeric_limits<double>::max()};
    void Add(const float* p) {
        for (int k = 0; k < 3; ++k) {
            lo[k] = std::min(lo[k], static_cast<double>(p[k]));
            hi[k] = std::max(hi[k], static_cast<double>(p[k]));
        }
    }
    double Diagonal() const {
        double s = 0;
        for (int k = 0; k < 3; ++k) s += (hi[k] - lo[k]) * (hi[k] - lo[k]);
        return std::sqrt(s);
    }
};

/** How much of the segment a -> b lies inside the box (clipped slab by slab). */
double LengthInside(const double* a, const double* b, const Box& box) {
    double t0 = 0, t1 = 1;
    for (int k = 0; k < 3; ++k) {
        const double d = b[k] - a[k];
        if (std::fabs(d) < 1e-12) {
            if (a[k] < box.lo[k] || a[k] > box.hi[k]) return 0;
            continue;
        }
        double ta = (box.lo[k] - a[k]) / d, tb = (box.hi[k] - a[k]) / d;
        if (ta > tb) std::swap(ta, tb);
        t0 = std::max(t0, ta);
        t1 = std::min(t1, tb);
        if (t0 >= t1) return 0;
    }
    double len = 0;
    for (int k = 0; k < 3; ++k) len += (b[k] - a[k]) * (b[k] - a[k]);
    return (t1 - t0) * std::sqrt(len);
}

/** Each joint's bones: to each child, or for a joint with none, its parent's
 *  bone carried on past it by that bone's length (a lone root: a point). */
std::vector<std::vector<std::pair<std::array<double, 3>, std::array<double, 3>>>> Bones(const Rig& rig) {
    const size_t n = rig.joints.size();
    std::vector<std::vector<std::pair<std::array<double, 3>, std::array<double, 3>>>> bones(n);
    auto at = [&](size_t i) { return std::array<double, 3>{rig.joints[i].at[0], rig.joints[i].at[1], rig.joints[i].at[2]}; };
    std::vector<bool> hasChild(n, false);
    for (size_t i = 0; i < n; ++i) {
        const int32_t p = rig.joints[i].parent;
        if (p < 0 || static_cast<size_t>(p) >= n) continue;
        hasChild[static_cast<size_t>(p)] = true;
        bones[static_cast<size_t>(p)].push_back({at(static_cast<size_t>(p)), at(i)});
    }
    for (size_t i = 0; i < n; ++i) {
        if (hasChild[i]) continue;
        const std::array<double, 3> a = at(i);
        std::array<double, 3> b = a;
        const int32_t p = rig.joints[i].parent;
        if (p >= 0 && static_cast<size_t>(p) < n) {
            const std::array<double, 3> pa = at(static_cast<size_t>(p));
            for (int k = 0; k < 3; ++k) b[k] = a[k] + (a[k] - pa[k]);
        }
        bones[i].push_back({a, b});
    }
    return bones;
}

int Depth(const Rig& rig, size_t joint) {
    int d = 0;
    for (int32_t p = rig.joints[joint].parent; p >= 0 && static_cast<size_t>(p) < rig.joints.size() && d < 4096; p = rig.joints[static_cast<size_t>(p)].parent) ++d;
    return d;
}

constexpr int32_t kStill = -1;

/** The joint index a part's box best belongs to, or kStill (see the header). */
int32_t GuessJoint(const Rig& rig, const Box& box, const std::vector<std::vector<std::pair<std::array<double, 3>, std::array<double, 3>>>>& bones) {
    // A flat part (a plane) still holds the bones that lie in it.
    Box padded = box;
    const double pad = std::max(box.Diagonal() * 0.01, 1e-5);
    for (int k = 0; k < 3; ++k) {
        padded.lo[k] -= pad;
        padded.hi[k] += pad;
    }
    size_t best = 0;
    double bestLen = 0;
    int bestDepth = -1;
    for (size_t j = 0; j < bones.size(); ++j) {
        double len = 0;
        for (const auto& [a, b] : bones[j]) len = std::max(len, LengthInside(a.data(), b.data(), padded));
        if (len <= 0) continue;
        const int depth = Depth(rig, j);
        // Within a hair of each other is a tie.
        const double hair = 1e-6 * std::max(1.0, box.Diagonal());
        if (len > bestLen + hair || (std::fabs(len - bestLen) <= hair && depth > bestDepth)) {
            best = j;
            bestLen = len;
            bestDepth = depth;
        }
    }
    if (bestLen > 0) return static_cast<int32_t>(best);
    // No bone enters it: a joint in it or on its edge (a lone root), the
    // deepest; else no joint, so it stays still (a lamp's floor plate).
    int32_t inside = kStill;
    int insideDepth = -1;
    for (size_t j = 0; j < rig.joints.size(); ++j) {
        const float* at = rig.joints[j].at;
        bool in = true;
        for (int k = 0; k < 3; ++k) in = in && at[k] >= padded.lo[k] && at[k] <= padded.hi[k];
        if (in && Depth(rig, j) > insideDepth) {
            inside = static_cast<int32_t>(j);
            insideDepth = Depth(rig, j);
        }
    }
    return inside;
}

const MeshPart* PartOf(const MeshData& mesh, uint16_t part) {
    for (const MeshPart& p : mesh.Parts()) if (p.part == part) return &p;
    return nullptr;
}

std::string PartName(const MeshData& mesh, uint16_t part) {
    const MeshPart* p = PartOf(mesh, part);
    return p && !p->name.empty() ? p->name : "Submesh " + std::to_string(part);
}

} // namespace

bool RunBindPartsOp(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const Rig* rig = mesh.GetRig();
    if (!rig || rig->joints.empty()) {
        error = "bindParts: the mesh has no skeleton; wire it into a Skeleton node's Mesh input first";
        return false;
    }
    // The faces of each part, and whether the part may be edited.
    std::map<uint16_t, std::vector<int32_t>> facesOf;
    std::map<uint16_t, bool> untouchable;
    for (size_t f = 0; f < mesh.Faces().size(); ++f) {
        const Face& face = mesh.Faces()[f];
        if (face.corners == 0) continue;
        facesOf[face.material].push_back(static_cast<int32_t>(f));
        if (face.flags & kUntouchable) untouchable[face.material] = true;
    }
    struct Choice {
        uint16_t part;
        int32_t joint;  // kStill: no joint, the part stays still
        bool guessed;
    };
    std::vector<Choice> choices;
    if (const json::Value* list = op.Find("parts")) {
        if (!list->IsArray() || list->AsArray().empty()) {
            error = "bindParts: parts is a list of { part, joint }";
            return false;
        }
        for (const json::Value& entry : list->AsArray()) {
            const json::Value* part = entry.IsObject() ? entry.Find("part") : nullptr;
            const json::Value* joint = entry.IsObject() ? entry.Find("joint") : nullptr;
            if (!part || !part->IsNumber() || part->AsNumber() < 0 || part->AsNumber() > 65535 || part->AsNumber() != std::floor(part->AsNumber()) || !joint) {
                error = "bindParts: each entry is { part: a submesh number, joint: an id, a name, or null to stay still }";
                return false;
            }
            const uint16_t p = static_cast<uint16_t>(part->AsNumber());
            if (facesOf.find(p) == facesOf.end()) {
                error = "bindParts: no faces in submesh " + std::to_string(p);
                return false;
            }
            if (untouchable[p]) {
                error = "bindParts: " + PartName(mesh, p) + " is hidden or locked; show and unlock it first";
                return false;
            }
            if (joint->IsNull()) {
                choices.push_back({p, kStill, false});
                continue;
            }
            int32_t index = -1;
            if (joint->IsNumber()) index = rig->IndexOfJoint(static_cast<uint32_t>(joint->AsNumber()));
            else if (joint->IsString()) {
                for (size_t j = 0; j < rig->joints.size(); ++j) {
                    if (rig->joints[j].name == joint->AsString()) {
                        index = static_cast<int32_t>(j);
                        break;
                    }
                }
            }
            if (index < 0) {
                error = "bindParts: no joint " + (joint->IsString() ? json::Quote(joint->AsString()) : std::to_string(static_cast<int64_t>(joint->AsNumber())));
                return false;
            }
            choices.push_back({p, index, false});
        }
    } else {
        const auto bones = Bones(*rig);
        for (const auto& [p, faces] : facesOf) {
            if (untouchable[p]) continue;
            Box box;
            for (int32_t f : faces) for (int32_t v : mesh.FaceVertices(f)) box.Add(mesh.Vertices()[static_cast<size_t>(v)].co);
            choices.push_back({p, GuessJoint(*rig, box, bones), true});
        }
        if (choices.empty()) {
            error = "bindParts: no shown, unlocked submesh to bind";
            return false;
        }
    }
    auto m = std::make_shared<MeshData>(mesh);
    const auto jointName = [&](int32_t j) { return j == kStill ? std::string("null") : json::Quote(rig->joints[static_cast<size_t>(j)].name); };
    // A mesh with no weights yet: the vertices no part takes go on the root.
    if (!mesh.HasWeights()) {
        VertexWeights root;
        root.weight[0] = 1;
        for (size_t v = 0; v < mesh.Vertices().size(); ++v) m->SetWeights(static_cast<int32_t>(v), root);
    }
    std::string parts = "[";
    for (size_t i = 0; i < choices.size(); ++i) {
        const Choice& c = choices[i];
        // No weight at all: the skin leaves the vertex where it rests.
        VertexWeights w;
        if (c.joint != kStill) {
            w.joint[0] = static_cast<uint16_t>(c.joint);
            w.weight[0] = 1;
        }
        for (int32_t f : facesOf[c.part]) for (int32_t v : mesh.FaceVertices(f)) m->SetWeights(v, w);
        parts += (i ? "," : "") + std::string("{\"part\":") + std::to_string(c.part) + ",\"name\":" + json::Quote(PartName(mesh, c.part)) +
                 ",\"joint\":" + jointName(c.joint) + ",\"guessed\":" + (c.guessed ? "true" : "false") + "}";
    }
    parts += "]";
    out.op = "bindParts";
    out.edit = true;
    out.geometry = true;
    out.label = choices.size() != 1                ? "Bind " + std::to_string(choices.size()) + " submeshes"
                : choices[0].joint == kStill ? "Unbind " + PartName(mesh, choices[0].part)
                                             : "Bind " + PartName(mesh, choices[0].part) + " to " + rig->joints[static_cast<size_t>(choices[0].joint)].name;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    out.factsJson = "\"bindParts\":{\"parts\":" + parts + "}";
    return true;
}

} // namespace magerie::mesh
