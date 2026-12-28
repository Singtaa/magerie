// The mesh's content hash (MeshFormat.h ContentHash): what Record Mode's
// board hash, a wired Mesh node's fed record (#1449) and the drift checks
// compare. Beside the format, not in it: the hash reads the mesh, never the
// bytes, and changes only when the content it names does.

#include "mesh/MeshFormat.h"

#include "mesh/MeshRig.h"
#include "mesh/MeshSockets.h"
#include "mesh/anim/Keys.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>

namespace magerie::mesh {

std::string ContentHash(const MeshData& m) {
    uint64_t h = 1469598103934665603ull;
    auto mix = [&](uint64_t v, int bytes) {
        for (int i = 0; i < bytes; ++i) {
            h ^= static_cast<uint8_t>(v >> (8 * i));
            h *= 1099511628211ull;
        }
    };
    mix(m.Vertices().size(), 4);
    mix(m.Edges().size(), 4);
    mix(m.Faces().size(), 4);
    mix(m.NextVertexId(), 4);
    mix(m.NextEdgeId(), 4);
    mix(m.NextFaceId(), 4);
    for (const Vertex& v : m.Vertices()) {
        mix(v.id, 4);
        for (float c : v.co) mix(static_cast<uint64_t>(static_cast<int64_t>(std::llround(static_cast<double>(c) * 1e5))), 8);
    }
    for (const Edge& e : m.Edges()) {
        mix(e.id, 4);
        mix(static_cast<uint32_t>(e.v[0]), 4);
        mix(static_cast<uint32_t>(e.v[1]), 4);
        mix(e.flags & kContentFlags, 1);
        mix(e.crease, 1);
    }
    for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
        const Face& f = m.Faces()[fi];
        mix(f.id, 4);
        mix(f.material, 2);
        mix(f.flags & kContentFlags, 1);
        for (int32_t v : m.FaceVertices(static_cast<int32_t>(fi))) mix(static_cast<uint32_t>(v), 4);
    }
    // The corners' UVs are content too. A mesh with none hashes as it did
    // before there were any.
    if (m.HasUVs()) {
        for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
            for (int32_t l : m.FaceLoops(static_cast<int32_t>(fi))) {
                for (float c : m.Loops()[l].uv) mix(static_cast<uint64_t>(static_cast<int64_t>(std::llround(static_cast<double>(c) * 1e5))), 8);
            }
        }
    }
    // So are the vertices' layers. A mesh with none hashes as it did before.
    auto mixNumber = [&](float c) { mix(static_cast<uint64_t>(static_cast<int64_t>(std::llround(static_cast<double>(c) * 1e5))), 8); };
    if (m.HasWeights()) {
        mix('W', 1);
        for (const VertexWeights& w : m.Weights()) {
            for (int k = 0; k < 4; ++k) {
                mix(w.weight[k] > 0 ? w.joint[k] : 0, 2);
                mixNumber(w.weight[k]);
            }
        }
    }
    // Authored normals, when there are any (a mesh without hashes as before).
    if (const CornerLayer* authored = m.Corners(CornerKind::Normal)) {
        mix('N', 1);
        for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
            for (int32_t l : m.FaceLoops(static_cast<int32_t>(fi))) {
                for (int c = 0; c < 3; ++c) mixNumber(authored->values[static_cast<size_t>(l) * 3 + static_cast<size_t>(c)]);
            }
        }
    }
    // Painted colours, the same.
    if (const CornerLayer* painted = m.Corners(CornerKind::Colour)) {
        mix('V', 1);
        for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
            for (int32_t l : m.FaceLoops(static_cast<int32_t>(fi))) {
                for (int c = 0; c < 4; ++c) mixNumber(painted->values[static_cast<size_t>(l) * 4 + static_cast<size_t>(c)]);
            }
        }
    }
    // The second UVs, the same.
    if (const CornerLayer* second = m.Corners(CornerKind::GlowUV)) {
        mix('G', 1);
        for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
            for (int32_t l : m.FaceLoops(static_cast<int32_t>(fi))) {
                for (int c = 0; c < 2; ++c) mixNumber(second->values[static_cast<size_t>(l) * 2 + static_cast<size_t>(c)]);
            }
        }
    }
    for (const FloatLayer& layer : m.FloatLayers()) {
        mix('F', 1);
        for (char ch : layer.name) mix(static_cast<uint8_t>(ch), 1);
        mix(0, 1);
        for (float x : layer.values) mixNumber(x);
    }
    // The parts table, when there is one.
    for (const MeshPart& p : m.Parts()) {
        mix('P', 1);
        mix(p.part, 2);
        for (const std::string* s : {&p.name, &p.group, &p.variant}) {
            for (char ch : *s) mix(static_cast<uint8_t>(ch), 1);
            mix(0, 1);
        }
        mix(PartBits(p), 1);
        // Mixed only when set, so a part hashes as it did before slots.
        if (p.slot != 0) mix(p.slot, 1);
        if (!p.extras.empty()) {
            mix('X', 1);
            for (char ch : p.extras) mix(static_cast<uint8_t>(ch), 1);
        }
        // Its frame, when placed (MeshPartFrame.h), so Apply Transforms is an edit.
        if (p.placed) {
            mix('F', 1);
            for (const float* v : {p.origin, p.turn, p.size})
                for (int k = 0; k < 3; ++k) {
                    uint32_t bits = 0;
                    std::memcpy(&bits, &v[k], 4);
                    mix(bits, 4);
                }
        }
    }
    // The sockets, when there are any (a mesh without hashes as before).
    if (!m.Sockets().empty()) {
        mix('S', 1);
        for (uint8_t b : SocketsLayerBytes(m)) mix(b, 1);
    }
    // The material slots, when not the single default one.
    if (!IsDefaultSlots(m.Slots())) {
        mix('M', 1);
        for (const MaterialSlot& slot : m.Slots()) {
            for (char ch : slot.name) mix(static_cast<uint8_t>(ch), 1);
            mix(0, 1);
            mix(static_cast<uint8_t>(slot.mode), 1);
            mixNumber(slot.cutoff);
            mix((slot.twoSided ? 1 : 0) | (slot.unlit ? 2 : 0) | (slot.white ? 4 : 0) | (slot.glowSecondUVs ? 8 : 0), 1);
            for (float c : slot.color) mixNumber(c);
        }
    }
    // And the rig: its joints, then each clip.
    if (const Rig* rig = m.GetRig(); rig && !rig->joints.empty()) {
        const auto mixName = [&](const std::string& s) {
            for (char ch : s) mix(static_cast<uint8_t>(ch), 1);
            mix(0, 1);
        };
        mix('S', 1);
        mix(rig->joints.size(), 4);
        for (size_t i = 0; i < rig->joints.size(); ++i) {
            const Joint& j = rig->joints[i];
            mixName(j.name);
            mix(static_cast<uint32_t>(j.parent), 4);
            for (float c : j.at) mixNumber(c);
            // Mixed only when not the default, so a rig hashes as it did
            // before joints had ids, orients and rotate orders.
            if (j.id != i + 1) mix(j.id, 4);
            if (j.orient[0] != 0 || j.orient[1] != 0 || j.orient[2] != 0 || j.orient[3] != 1) for (float c : j.orient) mixNumber(c);
            if (j.rotateOrder != RotateOrder::XYZ) mix(static_cast<uint8_t>(j.rotateOrder), 1);
            if (j.twistFrom != 0) {
                mix(j.twistFrom, 4);
                mixNumber(j.twistShare);
                if (j.bend) mix('B', 1);
            }
            if (j.motion.Holds()) {
                mix('M', 1);
                mix(static_cast<uint8_t>(j.motion.kind), 1);
                mix(j.motion.axis, 1);
                for (float c : j.motion.min) mixNumber(c);
                for (float c : j.motion.max) mixNumber(c);
            }
            if (j.fitted && m.WornFrom().empty()) {
                mix('F', 1);
                for (float c : j.fitAt) mixNumber(c);
                for (float c : j.fitOrient) mixNumber(c);
            }
        }
        if (!rig->armature.name.empty()) {
            mix('A', 1);
            mixName(rig->armature.name);
            for (float c : rig->armature.t) mixNumber(c);
            for (float c : rig->armature.r) mixNumber(c);
            for (float c : rig->armature.s) mixNumber(c);
        }
        if (!rig->controls.empty() || !rig->settings.empty()) {
            mix('K', 1);
            mixName(rig->controls);
            mixName(rig->settings);
        }
        if (!rig->pose.empty() && m.WornFrom().empty()) {
            mix('O', 1);
            for (const JointPose& p : rig->pose) {
                mix(p.joint, 4);
                for (float c : p.turn) mixNumber(c);
                for (float c : p.move) mixNumber(c);
            }
        }
        if (!rig->hold.empty() && m.WornFrom().empty()) {
            mix('H', 1);
            for (const HeldJoint& h : rig->hold) {
                mix(h.joint, 4);
                for (float c : h.turn) mixNumber(c);
                mix(h.placed ? 1 : 0, 1);
                if (h.placed) for (float c : h.place) mixNumber(c);
            }
        }
        if (!m.WornFrom().empty()) {
            mix('W', 1);
            mixName(m.WornFrom());
        }
        for (const auto& clip : rig->clips) {
            mix('C', 1);
            mixName(clip->name);
            mixNumber(clip->fps);
            mix(clip->frames, 4);
            mix(clip->loop ? 1 : 0, 1);
            for (const auto& [name, when] : clip->markers) {
                mixName(name);
                mixNumber(when);
            }
            for (const std::vector<Track>* tracks : {&clip->rotations, &clip->translations}) {
                mix(tracks->size(), 4);
                for (const Track& t : *tracks) {
                    mix(static_cast<uint32_t>(t.joint), 4);
                    for (float k : t.keys) mixNumber(k);
                }
            }
        }
        // A keyed clip's keys and eases (its bake is mixed above).
        for (const auto& keyed : rig->keyed) {
            mix('K', 1);
            mixName(keyed->name);
            for (const auto& ch : keyed->joints) {
                mix(ch.joint, 4);
                for (const JointKey& k : ch.keys) {
                    mixNumber(k.frame);
                    mix(static_cast<uint8_t>(k.ease), 1);
                }
            }
            for (const auto& ch : keyed->controls) {
                mixName(ch.control);
                for (const ControlKey& k : ch.keys) {
                    mixNumber(k.frame);
                    mix(static_cast<uint8_t>(k.ease), 1);
                }
            }
        }
    }
    char buf[17];
    std::snprintf(buf, sizeof buf, "%016llx", static_cast<unsigned long long>(h));
    return buf;
}

} // namespace magerie::mesh
