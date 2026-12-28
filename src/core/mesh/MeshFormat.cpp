#include "mesh/MeshFormat.h"
#include "mesh/MeshFormatBytes.h"
#include "mesh/MeshFormatCorners.h"
#include "mesh/MeshLayers.h"
#include "mesh/MeshSockets.h"

#include "mesh/MeshRig.h"
#include "mesh/anim/ClipEdit.h"
#include "mesh/anim/Keys.h"

#include "renderer/libdeflate/libdeflate.h"

#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <memory>

namespace magerie::mesh {

using namespace format;

namespace {

constexpr char kMagic[6] = {'M', 'G', 'M', 'E', 'S', 'H'};
constexpr size_t kHeaderBytes = 6 + 2 + 4;
constexpr int kDeflateLevel = 6;
// A body past this is not a mesh anyone box-modelled (the asset ceiling is
// about 954 MiB, docs/media-data-model.md).
constexpr uint32_t kMaxBodyBytes = 900u * 1024u * 1024u;

// A layer's kind byte: its number from MeshLayers.h, the one list.
constexpr uint8_t kLayerCornerUV = layer::CornerUV;
constexpr uint8_t kLayerVertexWeights = layer::VertexWeights;   // four u16 joints, four f32 weights a vertex
constexpr uint8_t kLayerVertexFloat = layer::VertexFloat;     // u16 name length, the name, one f32 a vertex
// The rig (version 4). A skeleton: u32 joints, then for each a name, its
// parent's index as i32 (-1 for a root) and its rest place, 3 f32. A clip,
// after the skeleton: a name, f32 fps, u32 frames, u8 loop, u32 markers
// (a name and f32 seconds each), then rotation tracks and place tracks, each
// a u32 count and for each track a u32 joint and its keys, 4 or 3 f32 a frame.
// Version 5: every layer is its kind, a u32 byte length, then its bytes.
// The skeleton starts with a u32 next joint id, and each joint is a u32 id,
// the name, the parent, the place, its orient (4 f32: x, y, z, w) and its
// rotate order (u8). Version 6, a rig with twist joints: each joint ends with
// its twist's driver id (u32, 0 for none) and share (f32). Controls: the rig controls and settings, each a u32
// length and the text.
constexpr uint8_t kLayerSkeleton = layer::Skeleton;
constexpr uint8_t kLayerClip = layer::Clip;
constexpr uint8_t kLayerRigControls = layer::RigControls;
// The parts table: u32 parts, each a u16 part, its name, group and variant
// (u16 length and the bytes each), u8 bits (PartBits). A layer kind of its own; in a
// version 5 file it carries its byte length as every layer does.
constexpr uint8_t kLayerParts = layer::Parts;
// Version 7 (docs/design/3d-material-slots.md section 5): the material
// slots, u32 count, each its name (u16 length and bytes), mode (u8),
// cutoff (f32), u8 flags (1 twoSided, 2 unlit; from version 8,
// 4 given white; from version 9, 8 its glow lies by the second UVs) and
// colour (4 f32). Written only when they are not the
// single default slot. In a v7 file each part adds its slot (u8) and extras
// (u32 length and the JSON text), and the
// skeleton ends with the armature: its name (u16 length and bytes, "" for
// none), then 10 f32 (t, r, s). Builds 87d2dd526 to 33960211e wrote this
// layout as version 6, which the reader tells from the rig's v6 by the
// skeleton's length (IsRigV6).
constexpr uint8_t kLayerSlots = layer::Slots;
// A keyed clip (anim/Keys.h), a layer each: its name (u16 length and
// bytes), f32 fps, u32 frames, u8 loop; u32 joint channels, each a u32
// joint id and u32 keys, a key its f32 frame, turn (4 f32), move (3 f32)
// and u8 ease (0 linear, 1 smooth, 2 hold); u32 control channels, each the
// control's name (u16 length and bytes) and u32 keys, a key its f32 frame,
// move (3 f32), turn (4 f32), roll, rock, toe tap, curl and spread (5 f32),
// u8 IK (as kLayerControlPose) and u8 ease. Its bake (the clip of its name)
// is not written: the reader makes it again. Not written for a worn mesh.
constexpr uint8_t kLayerKeyed = layer::Keyed;
// The Skeleton node a worn mesh wears (MeshWear.h): its node id, u16 length
// and the bytes. A worn mesh writes no clips: they are the skeleton's.
constexpr uint8_t kLayerWorn = layer::Worn;
// The rig's kept pose (anim/Pose.h): u32 entries, each a u32 joint id, its
// turn (4 f32, x y z w) and move (3 f32). Not written for a worn mesh: the
// pose is its Skeleton node's.
constexpr uint8_t kLayerPose = layer::Pose;
// The kept pose's control values (MeshRig.h ControlValue): u32 entries,
// each the control's name (u16 length and bytes), its move (3 f32), turn
// (4 f32), roll, rock, toe tap, curl and spread (5 f32) and IK (u8: 0 the
// control's default, 1 FK, 2 IK). Not written for a worn mesh.
constexpr uint8_t kLayerControlPose = layer::ControlPose;
// How the joints may turn (MeshRig.h JointMotion), written only when one
// holds something: u32 entries, each a u32 joint id, u8 kind (0 ball, 1
// hinge), u8 axis (0 X, 1 Y, 2 Z), min (3 f32) and max (3 f32) in degrees.
// A build that does not know it reads past it and turns the joints freely;
// a damaged one is skipped and said. Not written for a worn mesh.
constexpr uint8_t kLayerJointMotion = layer::JointMotion;
// The submeshes' own frames (MeshPartFrame.h), written only when one is
// placed, and then the file is version 7: u32 entries, each a u16 part, its
// origin, turn (degrees) and size (3 f32 each). A build that does not know
// it reads past it and shows each submesh's frame from its faces; a damaged
// one is skipped and said. The points never depend on it.
constexpr uint8_t kLayerPartFrame = layer::PartFrame;
// The fit references (MeshRig.h Joint::fitted): u32 entries, each a u32
// joint id, its fitAt (3 f32) and fitOrient (4 f32). Only the fitted joints;
// not written for a worn mesh. An older build reads past it: the next fit
// there takes the body's places outright.
constexpr uint8_t kLayerFit = layer::BodyFit;
// The bend joints (MeshRig.h Joint::bend): u32 entries, each a u32 joint id
// of a driven joint whose share is of its driver's whole turn. An older
// build reads past it: the joint takes the twist only.
constexpr uint8_t kLayerBend = layer::BendJoints;
// A wired Mesh node's fed record (FedRecord, #1449): u16 length and the
// hash's text, u8 edited (0 or 1). Written only when the hash is set, and
// then the file is version 5 at least.
constexpr uint8_t kLayerFed = layer::Fed;
// The sockets and plugs (MeshSockets.h SocketsLayerBytes), written only when
// there is one, and then the file is version 7. An older build reads past it.
constexpr uint8_t kLayerSockets = layer::Sockets;
// The hold pose (MeshRig.h Rig::hold): u32 entries, each a u32 joint id, its
// turn (4 f32, x y z w), a u8 placed flag and, when 1, its place (3 f32), by id. Written only when one is held, and then
// the file is version 7. An older build reads past it: the hands follow the
// clips. Not written for a worn mesh.
constexpr uint8_t kLayerHold = layer::Hold;
// A clip's edit (anim/ClipEdit.h: Retime pins and Layers), a layer each:
// the clip's name (u16 length and bytes); u32 pins, each from and to (2
// f32, seconds); u32 layers, each its name (u16 length and bytes), f32
// weight, u8 muted, f32 fps and u32 joint channels, each a u32 joint id and
// u32 keys as kLayerKeyed's (f32 frame, turn 4 f32, move 3 f32, u8 ease).
// The clip layer before it holds the clip's source, not its bake; the reader
// bakes the edit again. Written only when a clip is edited, and then the
// file is version 7; an older build reads past it and plays the clip
// unedited. Not written for a worn mesh.
constexpr uint8_t kLayerClipEdit = layer::ClipEdit;
constexpr uint32_t kMaxClipFrames = 100000;

const Rig* RigOf(const MeshData& m) {
    const Rig* rig = m.GetRig();
    return rig && !rig->joints.empty() ? rig : nullptr;
}

size_t HeldJoints(const Rig& rig) {
    size_t n = 0;
    for (const Joint& j : rig.joints) if (j.motion.Holds()) ++n;
    return n;
}

bool HasTwists(const Rig& rig) {
    for (const Joint& j : rig.joints) if (j.twistFrom != 0) return true;
    return false;
}

// What only version 7 holds: slots, a part's slot or extras, an armature,
// a joint name outside the layer-name rule, authored normals.
bool NeedsV7(const MeshData& m) {
    if (!IsDefaultSlots(m.Slots())) return true;
    if (m.Corners(CornerKind::Normal)) return true;
    if (!m.Sockets().empty()) return true;
    for (const MeshPart& p : m.Parts()) if (p.slot != 0 || !p.extras.empty() || p.placed) return true;
    const Rig* rig = RigOf(m);
    if (!rig) return false;
    if (!rig->armature.name.empty() || !rig->hold.empty()) return true;
    for (const auto& c : rig->clips) if (c->edit && !c->edit->Empty()) return true;
    for (const Joint& j : rig->joints) if (!IsLayerName(j.name)) return true;
    return false;
}

// A twist-only rig stays version 6, so a build that knew only the rig's v6
// opens it.
uint16_t VersionFor(const MeshData& m, const FedRecord& fed) {
    // An older build refuses the file, so its next save cannot drop the slots,
    // the painted colours or a slot's given white.
    if (m.Corners(CornerKind::GlowUV)) return 9;
    for (const MaterialSlot& s : m.Slots()) if (s.glowSecondUVs) return 9;
    if (m.Slots().size() > kSlotsV7 || m.Corners(CornerKind::Colour)) return 8;
    for (const MaterialSlot& s : m.Slots()) if (s.white) return 8;
    if (NeedsV7(m)) return 7;
    if (const Rig* rig = RigOf(m)) return HasTwists(*rig) ? 6 : 5;
    // From 5 a layer carries its length, so an older build reads past it.
    if (!fed.hash.empty()) return 5;
    if (m.HasWeights() || !m.FloatLayers().empty()) return 3;
    return m.HasUVs() || !m.Parts().empty() ? uint16_t{2} : uint16_t{1};
}

// A fed record's whole shape: u16 length, that many bytes of text, u8 0 or 1.
// A sockets layer (u32 rows first) never has it, so the try builds' sockets
// under the fed record's number are told apart (the reader, kLayerFed).
bool IsFedRecord(const uint8_t* p, size_t size) {
    if (size < 3) return false;
    const size_t length = static_cast<size_t>(p[0]) | (static_cast<size_t>(p[1]) << 8);
    return length > 0 && size == 2 + length + 1 && p[size - 1] <= 1;
}

void ReadPartBits(uint8_t bits, MeshPart& p) {
    p.visible = (bits & 1) != 0;
    p.locked = (bits & 2) != 0;
    p.shownByDefault = (bits & 4) ? !p.visible : p.visible;
}

// Two builds wrote version 6 differently. The rig's (2a8430ca9 and the rig
// branch): a twist pair on every joint, and nothing more. The material
// slots' (87d2dd526 to 33960211e): the twist pair, the armature after the
// joints, a part's slot and extras, the slots layer. The rig's writes v6
// only for a rig with twist joints, so a v6 file is the rig's exactly when
// it has a skeleton, no slots layer, and the skeleton's joints end on the
// layer's end (the slots' always has the armature, 42 bytes or more, after
// them). `r` stands at the first layer's kind.
bool IsRigV6(Reader r, uint32_t layers) {
    bool skeleton = false, endsOnJoints = false;
    for (uint32_t layer = 0; layer < layers; ++layer) {
        const uint8_t kind = r.U8();
        const size_t length = r.U32();
        if (!r.ok || !r.Need(length)) return false;
        const size_t layerEnd = r.at + length;
        if (kind == kLayerSlots) return false;
        if (kind == kLayerSkeleton && !skeleton) {
            skeleton = true;
            Reader s{r.p, layerEnd, r.at};
            const uint32_t count = s.U32();
            s.U32();  // the next joint id
            for (uint32_t j = 0; j < count && s.ok; ++j) {
                s.U32();          // id
                s.Text(s.U16());  // name
                s.Need(4 + 12 + 16 + 1 + 8);
                s.at += s.ok ? 4 + 12 + 16 + 1 + 8 : 0;  // parent, place, orient, order, twist pair
            }
            endsOnJoints = s.ok && s.at == layerEnd;
        }
        r.at = layerEnd;
    }
    return skeleton && endsOnJoints;
}

std::vector<uint8_t> Body(const MeshData& m, const FedRecord& fed) {
    std::vector<uint8_t> o;
    const auto& vs = m.Vertices();
    const auto& es = m.Edges();
    const auto& fs = m.Faces();
    const auto& ls = m.Loops();
    o.reserve(28 + vs.size() * 17 + es.size() * 14 + fs.size() * 15 + ls.size() * 8 + 4);
    PutU32(o, static_cast<uint32_t>(vs.size()));
    PutU32(o, static_cast<uint32_t>(es.size()));
    PutU32(o, static_cast<uint32_t>(fs.size()));
    PutU32(o, static_cast<uint32_t>(ls.size()));
    PutU32(o, m.NextVertexId());
    PutU32(o, m.NextEdgeId());
    PutU32(o, m.NextFaceId());
    for (const Vertex& v : vs) {
        PutU32(o, v.id);
        PutF32(o, v.co[0]);
        PutF32(o, v.co[1]);
        PutF32(o, v.co[2]);
        PutU8(o, v.flags);
    }
    for (const Edge& e : es) {
        PutU32(o, e.id);
        PutU32(o, static_cast<uint32_t>(e.v[0]));
        PutU32(o, static_cast<uint32_t>(e.v[1]));
        PutU8(o, e.flags);
        PutU8(o, e.crease);
    }
    // Faces in order with their loops renumbered to face order, so a mesh
    // whose loop array is in another order still saves the same bytes.
    uint32_t loopAt = 0;
    for (size_t fi = 0; fi < fs.size(); ++fi) {
        const Face& f = fs[fi];
        PutU32(o, f.id);
        PutU32(o, loopAt);
        PutU32(o, f.corners);
        PutU16(o, f.material);
        PutU8(o, f.flags);
        loopAt += f.corners;
    }
    for (size_t fi = 0; fi < fs.size(); ++fi) {
        for (int32_t li : m.FaceLoops(static_cast<int32_t>(fi))) {
            PutU32(o, static_cast<uint32_t>(ls[li].v));
            PutU32(o, static_cast<uint32_t>(ls[li].e));
        }
    }
    // Layers: the corners' UVs when the mesh has any, in the loops' order above.
    const Rig* rigged = RigOf(m);
    const bool controls = rigged && (!rigged->controls.empty() || !rigged->settings.empty());
    const bool worn = rigged && !m.WornFrom().empty();
    // A keyed clip's bake is not written (kLayerKeyed).
    const size_t keyedCount = rigged && !worn ? rigged->keyed.size() : 0;
    const size_t clipCount = rigged && !worn ? rigged->clips.size() - keyedCount : 0;
    const bool posed = rigged && !worn && !rigged->pose.empty();
    const bool valued = rigged && !worn && !rigged->controlPose.empty();
    const bool holding = rigged && !worn && !rigged->hold.empty();
    const size_t editCount = rigged && !worn ? static_cast<size_t>(std::count_if(rigged->clips.begin(), rigged->clips.end(), [](const auto& c) { return c->edit && !c->edit->Empty(); })) : 0;
    const size_t held = rigged && !worn ? HeldJoints(*rigged) : 0;
    const bool fitted = rigged && !worn && std::any_of(rigged->joints.begin(), rigged->joints.end(), [](const Joint& j) { return j.fitted; });
    const bool bent = rigged && std::any_of(rigged->joints.begin(), rigged->joints.end(), [](const Joint& j) { return j.bend && j.twistFrom != 0; });
    const size_t placedParts = static_cast<size_t>(std::count_if(m.Parts().begin(), m.Parts().end(), [](const MeshPart& p) { return p.placed; }));
    PutU32(o, static_cast<uint32_t>((m.HasUVs() ? 1 : 0) + (m.HasWeights() ? 1 : 0) + m.CornerLayers().size() + m.FloatLayers().size() +
                                   (rigged ? 1 + clipCount + keyedCount + editCount + (controls ? 1 : 0) + (worn ? 1 : 0) + (posed ? 1 : 0) + (valued ? 1 : 0) + (holding ? 1 : 0) + (held ? 1 : 0) + (fitted ? 1 : 0) + (bent ? 1 : 0) : 0) + (m.Parts().empty() ? 0 : 1) +
                                   (IsDefaultSlots(m.Slots()) ? 0 : 1) + (placedParts ? 1 : 0) + (m.Sockets().empty() ? 0 : 1) + (fed.hash.empty() ? 0 : 1)));
    // From version 5 a layer's byte length follows its kind, filled in once
    // the layer is written.
    const uint16_t version = VersionFor(m, fed);
    const bool sized = version >= 5;
    size_t lengthAt = 0;
    const auto begin = [&](uint8_t kind) {
        PutU8(o, kind);
        if (!sized) return;
        lengthAt = o.size();
        PutU32(o, 0);
    };
    const auto end = [&] {
        if (!sized) return;
        const uint32_t length = static_cast<uint32_t>(o.size() - lengthAt - 4);
        for (int i = 0; i < 4; ++i) o[lengthAt + i] = static_cast<uint8_t>(length >> (8 * i));
    };
    if (!IsDefaultSlots(m.Slots())) {
        begin(kLayerSlots);
        PutU32(o, static_cast<uint32_t>(m.Slots().size()));
        for (const MaterialSlot& slot : m.Slots()) {
            PutU16(o, static_cast<uint16_t>(slot.name.size()));
            o.insert(o.end(), slot.name.begin(), slot.name.end());
            PutU8(o, static_cast<uint8_t>(slot.mode));
            PutF32(o, slot.cutoff);
            PutU8(o, static_cast<uint8_t>((slot.twoSided ? 1 : 0) | (slot.unlit ? 2 : 0) | (slot.white ? 4 : 0) | (slot.glowSecondUVs ? 8 : 0)));
            for (float c : slot.color) PutF32(o, c);
        }
        end();
    }
    if (!m.Parts().empty()) {
        begin(kLayerParts);
        PutU32(o, static_cast<uint32_t>(m.Parts().size()));
        for (const MeshPart& p : m.Parts()) {
            PutU16(o, p.part);
            for (const std::string* s : {&p.name, &p.group, &p.variant}) {
                PutU16(o, static_cast<uint16_t>(s->size()));
                o.insert(o.end(), s->begin(), s->end());
            }
            PutU8(o, PartBits(p));
            if (version >= 7) {
                PutU8(o, p.slot);
                PutU32(o, static_cast<uint32_t>(p.extras.size()));
                o.insert(o.end(), p.extras.begin(), p.extras.end());
            }
        }
        end();
    }
    if (placedParts) {
        begin(kLayerPartFrame);
        PutU32(o, static_cast<uint32_t>(placedParts));
        for (const MeshPart& p : m.Parts()) {
            if (!p.placed) continue;
            PutU16(o, p.part);
            for (const float* v : {p.origin, p.turn, p.size})
                for (int k = 0; k < 3; ++k) PutF32(o, v[k]);
        }
        end();
    }
    if (!m.Sockets().empty()) {
        begin(kLayerSockets);
        const std::vector<uint8_t> rows = SocketsLayerBytes(m);
        o.insert(o.end(), rows.begin(), rows.end());
        end();
    }
    if (m.HasUVs()) {
        begin(kLayerCornerUV);
        for (size_t fi = 0; fi < fs.size(); ++fi) {
            for (int32_t li : m.FaceLoops(static_cast<int32_t>(fi))) {
                PutF32(o, ls[li].uv[0]);
                PutF32(o, ls[li].uv[1]);
            }
        }
        end();
    }
    for (const CornerLayer& corners : m.CornerLayers()) {
        begin(static_cast<uint8_t>(corners.kind));
        PutCorners(o, m, corners);
        end();
    }
    if (m.HasWeights()) {
        begin(kLayerVertexWeights);
        for (const VertexWeights& w : m.Weights()) {
            for (uint16_t j : w.joint) PutU16(o, j);
            for (float x : w.weight) PutF32(o, x);
        }
        end();
    }
    for (const FloatLayer& layer : m.FloatLayers()) {
        begin(kLayerVertexFloat);
        PutU16(o, static_cast<uint16_t>(layer.name.size()));
        o.insert(o.end(), layer.name.begin(), layer.name.end());
        for (float x : layer.values) PutF32(o, x);
        end();
    }
    if (const Rig* rig = RigOf(m)) {
        const auto putName = [&](const std::string& s) {
            PutU16(o, static_cast<uint16_t>(s.size()));
            o.insert(o.end(), s.begin(), s.end());
        };
        begin(kLayerSkeleton);
        PutU32(o, static_cast<uint32_t>(rig->joints.size()));
        PutU32(o, rig->nextJointId);
        for (const Joint& j : rig->joints) {
            PutU32(o, j.id);
            putName(j.name);
            PutU32(o, static_cast<uint32_t>(j.parent));
            for (float c : j.at) PutF32(o, c);
            for (float c : j.orient) PutF32(o, c);
            PutU8(o, static_cast<uint8_t>(j.rotateOrder));
            // Every joint of a v6 or later file has the pair, so the reader keeps step.
            if (version >= 6) {
                PutU32(o, j.twistFrom);
                PutF32(o, j.twistShare);
            }
        }
        if (version >= 7) {
            putName(rig->armature.name);
            for (float c : rig->armature.t) PutF32(o, c);
            for (float c : rig->armature.r) PutF32(o, c);
            for (float c : rig->armature.s) PutF32(o, c);
        }
        end();
        if (controls) {
            begin(kLayerRigControls);
            PutU32(o, static_cast<uint32_t>(rig->controls.size()));
            o.insert(o.end(), rig->controls.begin(), rig->controls.end());
            PutU32(o, static_cast<uint32_t>(rig->settings.size()));
            o.insert(o.end(), rig->settings.begin(), rig->settings.end());
            end();
        }
        if (worn) {
            begin(kLayerWorn);
            putName(m.WornFrom());
            end();
        }
        if (posed) {
            begin(kLayerPose);
            PutU32(o, static_cast<uint32_t>(rig->pose.size()));
            for (const JointPose& p : rig->pose) {
                PutU32(o, p.joint);
                for (float c : p.turn) PutF32(o, c);
                for (float c : p.move) PutF32(o, c);
            }
            end();
        }
        if (holding) {
            begin(kLayerHold);
            PutU32(o, static_cast<uint32_t>(rig->hold.size()));
            for (const HeldJoint& h : rig->hold) {
                PutU32(o, h.joint);
                for (float c : h.turn) PutF32(o, c);
                PutU8(o, h.placed ? 1 : 0);
                if (h.placed) for (float c : h.place) PutF32(o, c);
            }
            end();
        }
        if (bent) {
            begin(kLayerBend);
            PutU32(o, static_cast<uint32_t>(std::count_if(rig->joints.begin(), rig->joints.end(), [](const Joint& j) { return j.bend && j.twistFrom != 0; })));
            for (const Joint& j : rig->joints) if (j.bend && j.twistFrom != 0) PutU32(o, j.id);
            end();
        }
        if (fitted) {
            begin(kLayerFit);
            PutU32(o, static_cast<uint32_t>(std::count_if(rig->joints.begin(), rig->joints.end(), [](const Joint& j) { return j.fitted; })));
            for (const Joint& j : rig->joints) {
                if (!j.fitted) continue;
                PutU32(o, j.id);
                for (float c : j.fitAt) PutF32(o, c);
                for (float c : j.fitOrient) PutF32(o, c);
            }
            end();
        }
        if (valued) {
            begin(kLayerControlPose);
            PutU32(o, static_cast<uint32_t>(rig->controlPose.size()));
            for (const ControlValue& v : rig->controlPose) {
                putName(v.control);
                for (float c : v.move) PutF32(o, c);
                for (float c : v.turn) PutF32(o, c);
                for (float c : {v.roll, v.rock, v.toeTap, v.curl, v.spread}) PutF32(o, c);
                PutU8(o, static_cast<uint8_t>(v.ik + 1));
            }
            end();
        }
        if (held) {
            begin(kLayerJointMotion);
            PutU32(o, static_cast<uint32_t>(held));
            for (const Joint& j : rig->joints) {
                if (!j.motion.Holds()) continue;
                PutU32(o, j.id);
                PutU8(o, static_cast<uint8_t>(j.motion.kind));
                PutU8(o, j.motion.axis);
                for (float c : j.motion.min) PutF32(o, c);
                for (float c : j.motion.max) PutF32(o, c);
            }
            end();
        }
        for (const auto& keyed : rig->keyed) {
            if (worn) break;
            begin(kLayerKeyed);
            putName(keyed->name);
            PutF32(o, keyed->fps);
            PutU32(o, keyed->frames);
            PutU8(o, keyed->loop ? 1 : 0);
            PutU32(o, static_cast<uint32_t>(keyed->joints.size()));
            for (const auto& ch : keyed->joints) {
                PutU32(o, ch.joint);
                PutU32(o, static_cast<uint32_t>(ch.keys.size()));
                for (const JointKey& k : ch.keys) {
                    PutF32(o, k.frame);
                    for (float c : k.value.turn) PutF32(o, c);
                    for (float c : k.value.move) PutF32(o, c);
                    PutU8(o, static_cast<uint8_t>(k.ease));
                }
            }
            PutU32(o, static_cast<uint32_t>(keyed->controls.size()));
            for (const auto& ch : keyed->controls) {
                putName(ch.control);
                PutU32(o, static_cast<uint32_t>(ch.keys.size()));
                for (const ControlKey& k : ch.keys) {
                    const ControlValue& v = k.value;
                    PutF32(o, k.frame);
                    for (float c : v.move) PutF32(o, c);
                    for (float c : v.turn) PutF32(o, c);
                    for (float c : {v.roll, v.rock, v.toeTap, v.curl, v.spread}) PutF32(o, c);
                    PutU8(o, static_cast<uint8_t>(v.ik + 1));
                    PutU8(o, static_cast<uint8_t>(k.ease));
                }
            }
            end();
        }
        for (const auto& edited : rig->clips) {
            if (worn) break;
            if (rig->FindKeyed(edited->name)) continue;
            // An edited clip writes its source; kLayerClipEdit its edit.
            const Clip* clip = edited->source ? edited->source.get() : edited.get();
            begin(kLayerClip);
            putName(clip->name);
            PutF32(o, clip->fps);
            PutU32(o, clip->frames);
            PutU8(o, clip->loop ? 1 : 0);
            PutU32(o, static_cast<uint32_t>(clip->markers.size()));
            for (const auto& [name, when] : clip->markers) {
                putName(name);
                PutF32(o, when);
            }
            for (const std::vector<Track>* tracks : {&clip->rotations, &clip->translations}) {
                // Written in joint order whatever order a rig holds them in:
                // the reader takes a clip's tracks in that order.
                std::vector<const Track*> ordered;
                for (const Track& t : *tracks) ordered.push_back(&t);
                assert(std::is_sorted(ordered.begin(), ordered.end(), [](const Track* a, const Track* b) { return a->joint < b->joint; }));
                std::stable_sort(ordered.begin(), ordered.end(), [](const Track* a, const Track* b) { return a->joint < b->joint; });
                PutU32(o, static_cast<uint32_t>(ordered.size()));
                for (const Track* t : ordered) {
                    PutU32(o, static_cast<uint32_t>(t->joint));
                    for (float k : t->keys) PutF32(o, k);
                }
            }
            end();
        }
        for (const auto& clip : rig->clips) {
            if (worn) break;
            if (!clip->edit || clip->edit->Empty()) continue;
            const ClipEdit& e = *clip->edit;
            begin(kLayerClipEdit);
            putName(clip->name);
            PutU32(o, static_cast<uint32_t>(e.pins.size()));
            for (const RetimePin& p : e.pins) {
                PutF32(o, p.from);
                PutF32(o, p.to);
            }
            PutU32(o, static_cast<uint32_t>(e.layers.size()));
            for (const EditLayer& layer : e.layers) {
                putName(layer.name);
                PutF32(o, layer.weight);
                PutU8(o, layer.muted ? 1 : 0);
                PutF32(o, layer.keys.fps);
                PutU32(o, static_cast<uint32_t>(layer.keys.joints.size()));
                for (const auto& ch : layer.keys.joints) {
                    PutU32(o, ch.joint);
                    PutU32(o, static_cast<uint32_t>(ch.keys.size()));
                    for (const JointKey& k : ch.keys) {
                        PutF32(o, k.frame);
                        for (float c : k.value.turn) PutF32(o, c);
                        for (float c : k.value.move) PutF32(o, c);
                        PutU8(o, static_cast<uint8_t>(k.ease));
                    }
                }
            }
            end();
        }
    }
    if (!fed.hash.empty()) {
        begin(kLayerFed);
        PutU16(o, static_cast<uint16_t>(fed.hash.size()));
        o.insert(o.end(), fed.hash.begin(), fed.hash.end());
        PutU8(o, fed.edited ? 1 : 0);
        end();
    }
    const MeshOrigin& origin = m.Origin();
    PutU8(o, static_cast<uint8_t>(origin.kind));
    PutU16(o, static_cast<uint16_t>(origin.shape.size()));
    o.insert(o.end(), origin.shape.begin(), origin.shape.end());
    PutU32(o, static_cast<uint32_t>(origin.settingsJson.size()));
    o.insert(o.end(), origin.settingsJson.begin(), origin.settingsJson.end());
    return o;
}

} // namespace

// A part's byte: 1 shown, 2 locked, 4 the file's say differs from 1 (Reset
// flips it back). A part neither locked nor changed writes 0 or 1, as a
// file from before locks did.
uint8_t PartBits(const MeshPart& p) {
    return static_cast<uint8_t>((p.visible ? 1 : 0) | (p.locked ? 2 : 0) | (p.shownByDefault != p.visible ? 4 : 0));
}

std::vector<uint8_t> Serialize(const MeshData& mesh, const FedRecord& fed) {
    const std::vector<uint8_t> body = Body(mesh, fed);
    std::unique_ptr<libdeflate_compressor, decltype(&libdeflate_free_compressor)> compressor(
        libdeflate_alloc_compressor(kDeflateLevel), libdeflate_free_compressor);
    std::vector<uint8_t> out;
    out.insert(out.end(), kMagic, kMagic + 6);
    PutU16(out, VersionFor(mesh, fed));
    PutU32(out, static_cast<uint32_t>(body.size()));
    if (!compressor) return {};
    const size_t bound = libdeflate_deflate_compress_bound(compressor.get(), body.size());
    out.resize(kHeaderBytes + bound);
    const size_t packed = libdeflate_deflate_compress(compressor.get(), body.data(), body.size(), out.data() + kHeaderBytes, bound);
    if (packed == 0) return {};
    out.resize(kHeaderBytes + packed);
    return out;
}

bool Deserialize(const uint8_t* bytes, size_t size, MeshData& out, std::string* why, FedRecord* fedOut) {
    auto fail = [&](const char* s) {
        if (why) *why = s;
        return false;
    };
    if (!bytes || size < kHeaderBytes || std::memcmp(bytes, kMagic, 6) != 0) return fail("not a .mmesh file");
    Reader h{bytes + 6, size - 6};
    const uint16_t version = h.U16();
    const uint32_t bodyBytes = h.U32();
    if (version == 0 || version > kFormatVersion) return fail("a .mmesh from a newer Magerie");
    if (bodyBytes > kMaxBodyBytes) return fail("a .mmesh too large to read");
    std::vector<uint8_t> body(bodyBytes);
    std::unique_ptr<libdeflate_decompressor, decltype(&libdeflate_free_decompressor)> d(
        libdeflate_alloc_decompressor(), libdeflate_free_decompressor);
    if (!d) return fail("out of memory");
    size_t got = 0;
    if (libdeflate_deflate_decompress(d.get(), bytes + kHeaderBytes, size - kHeaderBytes, body.data(), body.size(), &got)
            != LIBDEFLATE_SUCCESS || got != bodyBytes) {
        return fail("a damaged .mmesh (it does not inflate)");
    }
    Reader r{body.data(), body.size()};
    const uint32_t nv = r.U32(), ne = r.U32(), nf = r.U32(), nl = r.U32();
    const uint32_t nextV = r.U32(), nextE = r.U32(), nextF = r.U32();
    // Each element takes at least its fixed size: a count beyond the body is a lie.
    const uint64_t need = 28ull + nv * 17ull + ne * 14ull + nf * 15ull + nl * 8ull + 4ull + 7ull;
    if (!r.ok || need > body.size()) return fail("a damaged .mmesh (its counts overrun it)");
    MeshData m;
    for (uint32_t i = 0; i < nv; ++i) {
        const uint32_t id = r.U32();
        float co[3];
        co[0] = r.F32();
        co[1] = r.F32();
        co[2] = r.F32();
        const uint8_t flags = r.U8();
        if (!std::isfinite(co[0]) || !std::isfinite(co[1]) || !std::isfinite(co[2])) return fail("a .mmesh with a non-finite position");
        if (id == 0 || id >= nextV) return fail("a .mmesh with a vertex id past its counter");
        m.AddVertexWithId(id, co, flags);
    }
    for (uint32_t i = 0; i < ne; ++i) {
        Edge e;
        e.id = r.U32();
        e.v[0] = static_cast<int32_t>(r.U32());
        e.v[1] = static_cast<int32_t>(r.U32());
        e.flags = r.U8();
        e.crease = r.U8();
        if (e.id == 0 || e.id >= nextE) return fail("a .mmesh with an edge id past its counter");
        if (static_cast<uint32_t>(e.v[0]) >= nv || static_cast<uint32_t>(e.v[1]) >= nv) return fail("a .mmesh edge names a missing vertex");
        m.LoaderAppendEdge(e);
    }
    uint32_t loopAt = 0;
    for (uint32_t i = 0; i < nf; ++i) {
        Face f;
        f.id = r.U32();
        const uint32_t first = r.U32();
        f.corners = r.U32();
        f.material = r.U16();
        f.flags = r.U8();
        if (f.id == 0 || f.id >= nextF) return fail("a .mmesh with a face id past its counter");
        if (first != loopAt || f.corners < 3 || static_cast<uint64_t>(loopAt) + f.corners > nl) return fail("a .mmesh face with bad corners");
        f.firstLoop = static_cast<int32_t>(first);
        loopAt += f.corners;
        m.LoaderAppendFace(f);
    }
    if (loopAt != nl) return fail("a .mmesh whose loops do not match its faces");
    for (uint32_t i = 0; i < nl; ++i) {
        Loop l;
        l.v = static_cast<int32_t>(r.U32());
        l.e = static_cast<int32_t>(r.U32());
        if (static_cast<uint32_t>(l.v) >= nv || static_cast<uint32_t>(l.e) >= ne) return fail("a .mmesh loop names a missing element");
        m.LoaderAppendLoop(l);
    }
    const uint32_t layers = r.U32();
    if (!r.ok) return fail("a truncated .mmesh");
    if ((layers > 0 && version < 2) || layers > 4096) return fail("a .mmesh with attribute layers this build cannot read");
    std::vector<float> uvs;
    CornerReads corners;
    std::vector<VertexWeights> weights;
    std::vector<FloatLayer> floats;
    bool sawUVs = false, sawWeights = false, sawMotion = false;
    std::shared_ptr<Rig> rig;
    std::string wornFrom;
    FedRecord fed;
    std::vector<MeshPart> parts;
    std::vector<MaterialSlot> slots;
    // What the mesh opened without, or with mended: said in the load's
    // notice (docs/design/mmesh-bad-layer.md, #1262).
    std::vector<std::string> skipped;
    // The armature, a part's slot and extras, the slots layer: v7, or the
    // material slots' v6 (IsRigV6).
    const bool slotsLayout = version >= 7 || (version == 6 && !IsRigV6(r, layers));
    const size_t bodyEnd = r.n;
    bool skeletonSkipped = false, newerKinds = false, sawFrames = false, sawSockets = false;
    std::vector<MeshSocket> sockets;
    // kLayerClipEdit: applied once the clips and keyed bakes are in.
    std::vector<std::pair<std::string, std::shared_ptr<ClipEdit>>> clipEdits;
    struct PlacedFrame {
        uint16_t part = 0;
        float origin[3], turn[3], size[3];
    };
    std::vector<PlacedFrame> frames;
    size_t badUVs = 0, badWeights = 0, weightless = 0;
    for (uint32_t layer = 0; layer < layers; ++layer) {
        const uint8_t kind = r.U8();
        // Version 5: the layer's length, so its end is known and a kind
        // this build does not know is read past.
        const size_t length = version >= 5 ? r.U32() : 0;
        if (!r.ok || (version >= 5 && !r.Need(length))) return fail("a truncated .mmesh");
        const size_t layerEnd = r.at + length;
        // From version 5 the layer's length is trusted and its contents are
        // in doubt: the reader ends at the layer's end, so a read past it
        // fails this layer only. Before 5 every fault fails the mesh.
        if (version >= 5) r.n = layerEnd;
        // Set when the layer is put aside: why the mesh would fail (before
        // version 5), and what the notice says (from 5).
        const char* failWhy = nullptr;
        std::string notice;
        auto setAside = [&](const char* why, std::string say) {
            if (failWhy) return;
            failWhy = why;
            notice = std::move(say);
        };
        if (kind == kLayerCornerUV && !sawUVs) {
            sawUVs = true;
            uvs.resize(static_cast<size_t>(nl) * 2);
            if (!r.Need(uvs.size() * 4)) {
                setAside("a truncated .mmesh", "skipped the UVs (the layer is short)");
            } else {
                // A UV that is not a number is mended to 0: skipping the
                // layer would unwrap the whole mesh to nothing.
                for (size_t i = 0; i < uvs.size(); i += 2) {
                    float u = r.F32(), v = r.F32();
                    if (!std::isfinite(u) || !std::isfinite(v)) {
                        if (version < 5) setAside("a .mmesh with a non-finite UV", "");
                        ++badUVs;
                        u = v = 0;
                    }
                    uvs[i] = u;
                    uvs[i + 1] = v;
                }
            }
            if (failWhy) uvs.clear();
        } else if (corners.Takes(kind, version)) {
            std::string say;
            if (const char* why = corners.Read(kind, nl, r, say)) setAside(why, std::move(say));
        } else if (kind == kLayerVertexWeights && !sawWeights && version >= 3) {
            sawWeights = true;
            weights.resize(nv);
            if (!r.Need(static_cast<size_t>(nv) * 24)) {
                setAside("a truncated .mmesh", "skipped the skin weights (the layer is short)");
            } else {
                // A weight that is not a number, or below 0, is dropped and
                // the vertex's others renormalised.
                for (VertexWeights& w : weights) {
                    for (uint16_t& j : w.joint) j = r.U16();
                    bool bad = false;
                    float sum = 0;
                    for (float& x : w.weight) {
                        x = r.F32();
                        if (!std::isfinite(x) || x < 0) {
                            bad = true;
                            x = 0;
                        }
                        sum += x;
                    }
                    if (!bad) continue;
                    if (version < 5) setAside("a .mmesh with a bad joint weight", "");
                    ++badWeights;
                    if (sum > 0) for (float& x : w.weight) x /= sum;
                    else ++weightless;
                }
            }
            if (failWhy) weights.clear();
        } else if (kind == kLayerVertexFloat && version >= 3) {
            FloatLayer made;
            made.name = r.Text(r.U16());
            if (!r.ok || !IsLayerName(made.name)) {
                setAside("a .mmesh with a badly named attribute layer", "skipped an attribute layer (its name)");
            } else if (std::any_of(floats.begin(), floats.end(), [&](const FloatLayer& f) { return f.name == made.name; })) {
                setAside("a .mmesh whose attribute layers are out of order", "skipped a second attribute layer \"" + made.name + "\"");
            } else if (version < 5 && !floats.empty() && !(floats.back().name < made.name)) {
                setAside("a .mmesh whose attribute layers are out of order", "");
            } else if (!r.Need(static_cast<size_t>(nv) * 4)) {
                setAside("a truncated .mmesh", "skipped the attribute layer \"" + made.name + "\" (the layer is short)");
            } else {
                made.values.resize(nv);
                for (float& x : made.values) {
                    x = r.F32();
                    if (!std::isfinite(x)) setAside("a .mmesh with a non-finite attribute", "skipped the attribute layer \"" + made.name + "\" (a value that is not a number)");
                }
                // Out of name order (the order written against the order
                // read, the clips' fault) loses nothing: sorted below.
                if (!failWhy) floats.push_back(std::move(made));
            }
        } else if (kind == kLayerSkeleton && !rig && !skeletonSkipped && version >= 4) {
            const char* badRig = "a .mmesh with a bad skeleton";
            auto bad = [&]() { setAside(badRig, "opened without its rig (its skeleton is damaged): no joints, clips or skin weights"); };
            const uint32_t count = r.U32();
            if (!r.ok || count == 0 || count > 4096) bad();
            auto made = std::make_shared<Rig>();
            if (!failWhy && version >= 5) made->nextJointId = r.U32();
            for (uint32_t j = 0; j < count && !failWhy; ++j) {
                Joint joint;
                if (version >= 5) joint.id = r.U32();
                joint.name = r.Text(r.U16());
                joint.parent = static_cast<int32_t>(r.U32());
                for (float& c : joint.at) c = r.F32();
                uint8_t order = 0;
                if (version >= 5) {
                    for (float& c : joint.orient) c = r.F32();
                    order = r.U8();
                }
                if (version >= 6) {
                    joint.twistFrom = r.U32();
                    joint.twistShare = r.F32();
                }
                if (!r.ok) {
                    setAside("a truncated .mmesh", "opened without its rig (its skeleton is damaged): no joints, clips or skin weights");
                    break;
                }
                const float q = joint.orient[0] * joint.orient[0] + joint.orient[1] * joint.orient[1] + joint.orient[2] * joint.orient[2] + joint.orient[3] * joint.orient[3];
                if (!IsJointName(joint.name) || made->JointIndex(joint.name) != -1 || joint.parent < -1 || joint.parent >= static_cast<int32_t>(j) ||
                    !std::isfinite(joint.at[0]) || !std::isfinite(joint.at[1]) || !std::isfinite(joint.at[2]) || !(std::fabs(q - 1.0f) < 1e-3f) ||
                    !std::isfinite(joint.twistShare) || order >= kRotateOrders ||
                    (version >= 5 && (joint.id == 0 || joint.id >= made->nextJointId || made->IndexOfJoint(joint.id) != -1))) {
                    bad();
                    break;
                }
                joint.rotateOrder = static_cast<RotateOrder>(order);
                made->joints.push_back(std::move(joint));
            }
            if (!failWhy && slotsLayout) {
                Rig::Armature& a = made->armature;
                a.name = r.Text(r.U16());
                for (float& c : a.t) c = r.F32();
                for (float& c : a.r) c = r.F32();
                for (float& c : a.s) c = r.F32();
                bool finite = r.ok;
                for (float c : a.t) finite = finite && std::isfinite(c);
                for (float c : a.r) finite = finite && std::isfinite(c);
                for (float c : a.s) finite = finite && std::isfinite(c);
                if (!r.ok) setAside("a truncated .mmesh", "opened without its rig (its skeleton is damaged): no joints, clips or skin weights");
                else if (!finite || (!a.name.empty() && !IsJointName(a.name))) bad();
            }
            if (!failWhy) {
                // A version 4 skeleton: ids 1, 2, 3 ... in its order.
                made->AssignMissingIds();
                for (const Joint& j : made->joints) {
                    if (j.twistFrom != 0 && (made->IndexOfJoint(j.twistFrom) == -1 || j.parent == -1)) bad();
                }
            }
            // The rig controls, the clips and the weights name its joints:
            // without it they go too.
            if (failWhy) skeletonSkipped = true;
            else rig = std::move(made);
        } else if (kind == kLayerRigControls && rig && version >= 5) {
            rig->controls = r.Text(r.U32());
            rig->settings = r.Text(r.U32());
            if (!r.ok) {
                setAside("a truncated .mmesh", "skipped the rig's controls (the layer is damaged)");
                rig->controls.clear();
                rig->settings.clear();
            }
        } else if (kind == kLayerClip && rig && version >= 4) {
            // A clip that cannot be read is skipped and named. Tracks out of
            // joint order (a conform's, 18fa9e5e6 to the fix) are put in order.
            std::string bad;
            auto clip = std::make_shared<Clip>();
            clip->name = r.Text(r.U16());
            clip->fps = r.F32();
            clip->frames = r.U32();
            clip->loop = r.U8() != 0;
            const uint32_t markers = r.U32();
            if (!r.ok) bad = "the layer is damaged";
            else if (!IsLayerName(clip->name) || rig->FindClip(clip->name) || !std::isfinite(clip->fps) || !(clip->fps > 0) || clip->frames == 0 ||
                clip->frames > kMaxClipFrames || markers > 4096) {
                bad = "its name, rate or length";
            }
            for (uint32_t k = 0; k < markers && bad.empty(); ++k) {
                std::string name = r.Text(r.U16());
                const float when = r.F32();
                if (!r.ok) bad = "the layer is damaged";
                else if (!IsLayerName(name) || !std::isfinite(when)) bad = "a marker";
                else clip->markers.emplace_back(std::move(name), when);
            }
            for (int pass = 0; pass < 2 && bad.empty(); ++pass) {
                std::vector<Track>& tracks = pass == 0 ? clip->rotations : clip->translations;
                const size_t width = pass == 0 ? 4 : 3;
                const uint32_t count = r.U32();
                if (!r.ok) bad = "the layer is damaged";
                else if (count > rig->joints.size()) bad = "its track count";
                for (uint32_t t = 0; t < count && bad.empty(); ++t) {
                    Track track;
                    track.joint = static_cast<int32_t>(r.U32());
                    const size_t numbers = static_cast<size_t>(clip->frames) * width;
                    if (!r.Need(numbers * 4)) {
                        bad = "the layer is damaged";
                        break;
                    }
                    if (track.joint < 0 || track.joint >= static_cast<int32_t>(rig->joints.size())) {
                        bad = "a track on no joint";
                        break;
                    }
                    track.keys.resize(numbers);
                    for (float& k : track.keys) {
                        k = r.F32();
                        if (!std::isfinite(k)) bad = "a key that is not a number";
                    }
                    tracks.push_back(std::move(track));
                }
                std::stable_sort(tracks.begin(), tracks.end(), [](const Track& a, const Track& b) { return a.joint < b.joint; });
                for (size_t t = 1; t < tracks.size() && bad.empty(); ++t) {
                    if (tracks[t - 1].joint == tracks[t].joint) bad = "two tracks on one joint";
                }
            }
            if (!bad.empty()) setAside(bad == "the layer is damaged" ? "a truncated .mmesh" : "a .mmesh with a bad clip", "skipped the clip \"" + clip->name + "\" (" + bad + ")");
            else rig->clips.push_back(std::move(clip));
        } else if (kind == kLayerSlots && slots.empty() && slotsLayout) {
            const uint32_t count = r.U32();
            auto bad = [&]() { setAside("a .mmesh with bad material slots", "skipped the material slots (the layer is damaged): one plain slot"); };
            if (!r.ok || count == 0 || count > kMaxSlots) bad();
            for (uint32_t i = 0; i < count && !failWhy; ++i) {
                MaterialSlot slot;
                slot.name = r.Text(r.U16());
                const uint8_t mode = r.U8();
                slot.cutoff = r.F32();
                const uint8_t flags = r.U8();
                for (float& c : slot.color) c = r.F32();
                bool finite = std::isfinite(slot.cutoff);
                for (float c : slot.color) finite = finite && std::isfinite(c);
                if (!r.ok || slot.name.empty() || slot.name.size() > 64 || mode > static_cast<uint8_t>(SlotMode::Additive) || !finite) {
                    bad();
                    break;
                }
                // A later build's flag: refused whole, or the next save drops it.
                if (version >= 8 && (flags & ~(version >= 9 ? 15 : 7)) != 0) return fail("a .mmesh from a newer Magerie");
                slot.mode = static_cast<SlotMode>(mode);
                slot.twoSided = (flags & 1) != 0;
                slot.unlit = (flags & 2) != 0;
                slot.white = (flags & 4) != 0 && slot.color[0] == 1 && slot.color[1] == 1 && slot.color[2] == 1;
                slot.glowSecondUVs = version >= 9 && (flags & 8) != 0;
                slots.push_back(std::move(slot));
            }
            if (failWhy) slots.clear();
        } else if (kind == kLayerParts && parts.empty()) {
            const uint32_t count = r.U32();
            auto bad = [&]() { setAside("a .mmesh with a bad parts table", "skipped the parts table (it is damaged): every part shows, unlocked, unnamed and in the first material slot"); };
            if (!r.ok || count == 0 || count > 65536) bad();
            for (uint32_t i = 0; i < count && !failWhy; ++i) {
                MeshPart p;
                p.part = r.U16();
                p.name = r.Text(r.U16());
                p.group = r.Text(r.U16());
                p.variant = r.Text(r.U16());
                ReadPartBits(r.U8(), p);
                if (slotsLayout) {
                    p.slot = r.U8();
                    p.extras = r.Text(r.U32());
                }
                if (!r.ok) {
                    bad();
                    break;
                }
                parts.push_back(std::move(p));
            }
            if (failWhy) parts.clear();
        } else if (kind == kLayerSockets && version >= 7 && !sawSockets) {
            sawSockets = true;
            // The rims stay as named numbers; only the rows can go.
            if (!SocketsFromLayer(r.p + r.at, layerEnd - r.at, sockets)) skipped.push_back("opened without its sockets (the kept ones are damaged)");
            r.at = layerEnd;
        } else if (kind == kLayerPartFrame && version >= 5 && !sawFrames) {
            sawFrames = true;
            const uint32_t count = r.U32();
            bool good = r.ok && count <= 65536;
            for (uint32_t i = 0; i < count && good; ++i) {
                PlacedFrame f;
                f.part = r.U16();
                for (float* v : {f.origin, f.turn, f.size})
                    for (int k = 0; k < 3; ++k) {
                        v[k] = r.F32();
                        good = good && std::isfinite(v[k]);
                    }
                for (int k = 0; k < 3 && good; ++k) good = std::fabs(f.size[k]) >= 1e-6f;
                good = good && r.ok;
                if (good) frames.push_back(f);
            }
            if (!good) {
                // Each submesh's frame comes from its faces; the points stay.
                frames.clear();
                skipped.push_back("opened with its submeshes' transforms from their faces (the kept ones are damaged)");
                r.at = layerEnd;
                r.ok = true;
            }
        } else if (kind == kLayerFed && version >= 7 && !sawSockets && !IsFedRecord(r.p + r.at, layerEnd - r.at) &&
                   SocketsFromLayer(r.p + r.at, layerEnd - r.at, sockets)) {
            // The try builds of 3 Dec 2026 (try 11, 12) wrote the sockets
            // table under 20 before the fed record took it: a layer that is
            // not a fed record's shape but reads whole as sockets is theirs.
            // Saved again, it goes under kLayerSockets.
            sawSockets = true;
            r.at = layerEnd;
        } else if (kind == kLayerFed && version >= 5 && fed.hash.empty()) {
            fed.hash = r.Text(r.U16());
            const uint8_t edited = r.U8();
            fed.edited = edited != 0;
            if (r.ok && (fed.hash.empty() || edited > 1)) setAside("a .mmesh with a bad fed record", "skipped what the mesh last took from its input");
            if (failWhy) fed = {};
        } else if (kind == kLayerWorn && rig && version >= 5 && wornFrom.empty()) {
            wornFrom = r.Text(r.U16());
        } else if (kind == kLayerPose && rig && version >= 5 && rig->pose.empty()) {
            const uint32_t count = r.U32();
            bool good = r.ok && count <= rig->joints.size();
            for (uint32_t i = 0; i < count && good; ++i) {
                JointPose p;
                p.joint = r.U32();
                for (float& c : p.turn) c = r.F32();
                for (float& c : p.move) c = r.F32();
                const float q = p.turn[0] * p.turn[0] + p.turn[1] * p.turn[1] + p.turn[2] * p.turn[2] + p.turn[3] * p.turn[3];
                good = r.ok && rig->IndexOfJoint(p.joint) != -1 && std::fabs(q - 1.0f) < 1e-3f && std::isfinite(p.move[0]) && std::isfinite(p.move[1]) &&
                       std::isfinite(p.move[2]) && (rig->pose.empty() || rig->pose.back().joint < p.joint);
                if (good) rig->pose.push_back(p);
            }
            if (!good) {
                // A damaged pose opens at rest; the skeleton stays.
                rig->pose.clear();
                skipped.push_back("opened at rest (its kept pose is damaged)");
                r.at = layerEnd;
                r.ok = true;
            }
        } else if (kind == kLayerHold && rig && version >= 7 && rig->hold.empty()) {
            const uint32_t count = r.U32();
            bool good = r.ok && count <= rig->joints.size();
            for (uint32_t i = 0; i < count && good; ++i) {
                HeldJoint h;
                h.joint = r.U32();
                for (float& c : h.turn) c = r.F32();
                const uint8_t placed = r.U8();
                h.placed = placed == 1;
                if (h.placed) for (float& c : h.place) c = r.F32();
                const float q = h.turn[0] * h.turn[0] + h.turn[1] * h.turn[1] + h.turn[2] * h.turn[2] + h.turn[3] * h.turn[3];
                good = r.ok && rig->IndexOfJoint(h.joint) != -1 && std::fabs(q - 1.0f) < 1e-3f && placed <= 1 && std::fabs(h.place[0]) <= kHoldPlaceMax &&
                       std::fabs(h.place[1]) <= kHoldPlaceMax && std::fabs(h.place[2]) <= kHoldPlaceMax && (rig->hold.empty() || rig->hold.back().joint < h.joint);
                if (good) rig->hold.push_back(h);
            }
            if (!good) {
                // A damaged hold opens with the hands free; the skeleton stays.
                rig->hold.clear();
                skipped.push_back("opened with its hands free (its hold pose is damaged)");
                r.at = layerEnd;
                r.ok = true;
            }
        } else if (kind == kLayerJointMotion && rig && version >= 5 && !sawMotion) {
            sawMotion = true;
            const uint32_t count = r.U32();
            bool good = r.ok && count <= rig->joints.size();
            std::vector<std::pair<int32_t, JointMotion>> read;
            for (uint32_t i = 0; i < count && good; ++i) {
                const int32_t at = rig->IndexOfJoint(r.U32());
                JointMotion m;
                const uint8_t kind = r.U8();
                m.kind = static_cast<MotionKind>(kind);
                m.axis = r.U8();
                for (float& c : m.min) c = r.F32();
                for (float& c : m.max) c = r.F32();
                good = r.ok && at != -1 && kind <= 1 && m.axis < 3;
                for (size_t k = 0; k < 3 && good; ++k) good = m.min[k] >= -180 && m.max[k] <= 180 && m.min[k] <= m.max[k];
                if (good) read.emplace_back(at, m);
            }
            if (good) {
                for (const auto& [at, m] : read) rig->joints[static_cast<size_t>(at)].motion = m;
            } else {
                // The joints turn freely; the skeleton stays.
                skipped.push_back("opened with its joints turning freely (their limits are damaged)");
                r.at = layerEnd;
                r.ok = true;
            }
        } else if (kind == kLayerFit && rig && version >= 5) {
            // A damaged reference is dropped: the next fit takes the body's
            // places outright, as an older build's would.
            const uint32_t count = r.U32();
            bool good = r.ok && count <= rig->joints.size();
            for (uint32_t i = 0; i < count && good; ++i) {
                const uint32_t id = r.U32();
                float at[3], orient[4];
                for (float& c : at) c = r.F32();
                for (float& c : orient) c = r.F32();
                const int32_t ji = rig->IndexOfJoint(id);
                good = r.ok && ji != -1 && std::isfinite(at[0]) && std::isfinite(at[1]) && std::isfinite(at[2]) &&
                       std::isfinite(orient[0]) && std::isfinite(orient[1]) && std::isfinite(orient[2]) && std::isfinite(orient[3]);
                if (!good) break;
                Joint& j = rig->joints[static_cast<size_t>(ji)];
                j.fitted = true;
                std::copy(at, at + 3, j.fitAt);
                std::copy(orient, orient + 4, j.fitOrient);
            }
            if (!good) {
                for (Joint& j : rig->joints) j.fitted = false;
                r.at = layerEnd;
                r.ok = true;
            }
        } else if (kind == kLayerBend && rig && version >= 5) {
            // A damaged list is dropped: its joints take the twist only, as
            // an older build's would.
            const uint32_t count = r.U32();
            bool good = r.ok && count <= rig->joints.size();
            std::vector<int32_t> bent;
            for (uint32_t i = 0; i < count && good; ++i) {
                const int32_t ji = rig->IndexOfJoint(r.U32());
                good = r.ok && ji != -1 && rig->joints[static_cast<size_t>(ji)].twistFrom != 0;
                if (good) bent.push_back(ji);
            }
            if (good) for (int32_t ji : bent) rig->joints[static_cast<size_t>(ji)].bend = true;
            else {
                r.at = layerEnd;
                r.ok = true;
            }
        } else if (kind == kLayerControlPose && rig && version >= 5 && rig->controlPose.empty()) {
            const uint32_t count = r.U32();
            bool good = r.ok && count <= 100000;
            for (uint32_t i = 0; i < count && good; ++i) {
                ControlValue v;
                v.control = r.Text(r.U16());
                for (float& c : v.move) c = r.F32();
                for (float& c : v.turn) c = r.F32();
                for (float* c : {&v.roll, &v.rock, &v.toeTap, &v.curl, &v.spread}) *c = r.F32();
                const uint8_t ik = r.U8();
                v.ik = static_cast<int8_t>(ik) - 1;
                const float q = v.turn[0] * v.turn[0] + v.turn[1] * v.turn[1] + v.turn[2] * v.turn[2] + v.turn[3] * v.turn[3];
                bool finite = true;
                for (float c : {v.move[0], v.move[1], v.move[2], v.roll, v.rock, v.toeTap, v.curl, v.spread}) finite = finite && std::isfinite(c);
                good = r.ok && ik <= 2 && finite && std::fabs(q - 1.0f) < 1e-3f && (rig->controlPose.empty() || rig->controlPose.back().control < v.control);
                if (good) rig->controlPose.push_back(std::move(v));
            }
            if (!good) {
                // Damaged control values open at rest; the joints' pose stays.
                rig->controlPose.clear();
                skipped.push_back("opened its controls at rest (their kept values are damaged)");
                r.at = layerEnd;
                r.ok = true;
            }
        } else if (kind == kLayerKeyed && rig && version >= 5) {
            // A keyed clip that cannot be read is skipped and named.
            std::string bad;
            auto keyed = std::make_shared<KeyedClip>();
            keyed->name = r.Text(r.U16());
            keyed->fps = r.F32();
            keyed->frames = r.U32();
            keyed->loop = r.U8() != 0;
            const auto unit = [](const float q[4]) { return std::fabs(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3] - 1.0f) < 1e-3f; };
            const uint32_t jointChannels = r.U32();
            if (!r.ok) bad = "the layer is damaged";
            else if (!IsLayerName(keyed->name) || rig->FindKeyed(keyed->name) || !std::isfinite(keyed->fps) || !(keyed->fps > 0) || keyed->frames < 2 ||
                     keyed->frames > kMaxClipFrames || jointChannels > rig->joints.size()) {
                bad = "its name, rate or length";
            }
            for (uint32_t c = 0; c < jointChannels && bad.empty(); ++c) {
                KeyedClip::JointChannel ch;
                ch.joint = r.U32();
                const uint32_t count = r.U32();
                if (!r.ok || !r.Need(static_cast<size_t>(count) * 33)) {
                    bad = "the layer is damaged";
                    break;
                }
                for (uint32_t k = 0; k < count && bad.empty(); ++k) {
                    JointKey key;
                    key.frame = r.F32();
                    for (float& x : key.value.turn) x = r.F32();
                    for (float& x : key.value.move) x = r.F32();
                    const uint8_t ease = r.U8();
                    key.value.joint = ch.joint;
                    key.ease = static_cast<Ease>(ease);
                    const bool finite = std::isfinite(key.frame) && std::isfinite(key.value.move[0]) && std::isfinite(key.value.move[1]) && std::isfinite(key.value.move[2]);
                    if (!finite || !unit(key.value.turn) || ease >= kEases || (!ch.keys.empty() && !(ch.keys.back().frame < key.frame))) bad = "a key";
                    else ch.keys.push_back(key);
                }
                if (bad.empty() && (ch.keys.empty() || (!keyed->joints.empty() && !(keyed->joints.back().joint < ch.joint)))) bad = "a joint's keys";
                if (bad.empty()) keyed->joints.push_back(std::move(ch));
            }
            const uint32_t controlChannels = bad.empty() ? r.U32() : 0;
            if (bad.empty() && (!r.ok || controlChannels > 100000)) bad = "the layer is damaged";
            for (uint32_t c = 0; c < controlChannels && bad.empty(); ++c) {
                KeyedClip::ControlChannel ch;
                ch.control = r.Text(r.U16());
                const uint32_t count = r.U32();
                if (!r.ok || !r.Need(static_cast<size_t>(count) * 54)) {
                    bad = "the layer is damaged";
                    break;
                }
                for (uint32_t k = 0; k < count && bad.empty(); ++k) {
                    ControlKey key;
                    ControlValue& v = key.value;
                    v.control = ch.control;
                    key.frame = r.F32();
                    for (float& x : v.move) x = r.F32();
                    for (float& x : v.turn) x = r.F32();
                    for (float* x : {&v.roll, &v.rock, &v.toeTap, &v.curl, &v.spread}) *x = r.F32();
                    const uint8_t ik = r.U8();
                    const uint8_t ease = r.U8();
                    v.ik = static_cast<int8_t>(ik) - 1;
                    key.ease = static_cast<Ease>(ease);
                    bool finite = std::isfinite(key.frame);
                    for (float x : {v.move[0], v.move[1], v.move[2], v.roll, v.rock, v.toeTap, v.curl, v.spread}) finite = finite && std::isfinite(x);
                    if (!finite || !unit(v.turn) || ik > 2 || ease >= kEases || (!ch.keys.empty() && !(ch.keys.back().frame < key.frame))) bad = "a key";
                    else ch.keys.push_back(std::move(key));
                }
                if (bad.empty() && (ch.keys.empty() || (!keyed->controls.empty() && !(keyed->controls.back().control < ch.control)))) bad = "a control's keys";
                if (bad.empty()) keyed->controls.push_back(std::move(ch));
            }
            if (!bad.empty()) setAside(bad == "the layer is damaged" ? "a truncated .mmesh" : "a .mmesh with a bad clip", "skipped the clip \"" + keyed->name + "\" (" + bad + ")");
            else rig->keyed.push_back(std::move(keyed));
        } else if (kind == kLayerClipEdit && rig && version >= 7) {
            // An edit that cannot be read is skipped and named: the clip
            // plays unedited.
            std::string bad;
            auto e = std::make_shared<ClipEdit>();
            const std::string name = r.Text(r.U16());
            const uint32_t pins = r.U32();
            if (!r.ok || !r.Need(static_cast<size_t>(pins) * 8)) bad = "the layer is damaged";
            for (uint32_t i = 0; i < pins && bad.empty(); ++i) {
                RetimePin p;
                p.from = r.F32();
                p.to = r.F32();
                e->pins.push_back(p);
            }
            const uint32_t layers = bad.empty() ? r.U32() : 0;
            if (bad.empty() && (!r.ok || layers > 64)) bad = "the layer is damaged";
            for (uint32_t i = 0; i < layers && bad.empty(); ++i) {
                EditLayer layer;
                layer.name = r.Text(r.U16());
                layer.weight = r.F32();
                layer.muted = r.U8() != 0;
                layer.keys.fps = r.F32();
                layer.keys.name = layer.name;
                const uint32_t channels = r.U32();
                if (!r.ok || channels > rig->joints.size()) {
                    bad = "the layer is damaged";
                    break;
                }
                for (uint32_t c = 0; c < channels && bad.empty(); ++c) {
                    KeyedClip::JointChannel ch;
                    ch.joint = r.U32();
                    const uint32_t count = r.U32();
                    if (!r.ok || !r.Need(static_cast<size_t>(count) * 33)) {
                        bad = "the layer is damaged";
                        break;
                    }
                    for (uint32_t k = 0; k < count; ++k) {
                        JointKey key;
                        key.frame = r.F32();
                        for (float& x : key.value.turn) x = r.F32();
                        for (float& x : key.value.move) x = r.F32();
                        key.value.joint = ch.joint;
                        key.ease = static_cast<Ease>(r.U8());
                        ch.keys.push_back(key);
                    }
                    layer.keys.joints.push_back(std::move(ch));
                }
                e->layers.push_back(std::move(layer));
            }
            const bool seen = std::any_of(clipEdits.begin(), clipEdits.end(), [&](const auto& p) { return p.first == name; });
            if (bad.empty() && (seen || e->Empty())) bad = "its clip";
            if (!bad.empty()) setAside(bad == "the layer is damaged" ? "a truncated .mmesh" : "a .mmesh with a bad clip edit", "opened the clip \"" + name + "\" unedited (" + bad + ")");
            else clipEdits.emplace_back(name, std::move(e));
        } else if (kind == kLayerClip || kind == kLayerRigControls || kind == kLayerPose || kind == kLayerControlPose || kind == kLayerKeyed || kind == kLayerJointMotion || kind == kLayerFit || kind == kLayerBend || kind == kLayerHold || kind == kLayerClipEdit) {
            // A clip or the controls with no skeleton: read past (a skipped
            // skeleton's notice says so).
            if (version < 5) return fail("a .mmesh with an attribute layer this build cannot read");
            r.at = layerEnd;
        } else if (version >= 5) {
            // A known kind seen twice, or one the layout does not use: read
            // past. A kind this build does not know: a later build's, said once.
            if (kind > kLayerSlots && !IsCornerLayer(kind) && kind != kLayerJointMotion && kind != kLayerPartFrame && kind != kLayerSockets && kind != kLayerFed && kind != kLayerHold) newerKinds = true;
            r.at = layerEnd;
        } else {
            return fail("a .mmesh with an attribute layer this build cannot read");
        }
        if (version < 5) {
            if (failWhy) return fail(failWhy);
            if (!r.ok) return fail("a truncated .mmesh");
            continue;
        }
        if (!failWhy && (!r.ok || r.at != layerEnd)) {
            // The contents end before or after the length: what was read is
            // in doubt, so the layer goes.
            notice = "skipped a layer whose length does not match it";
            failWhy = "a .mmesh layer whose length does not match it";
            if (kind == kLayerCornerUV) uvs.clear();
            else if (IsCornerLayer(kind)) corners.Drop(kind);
            else if (kind == kLayerVertexWeights) weights.clear();
            else if (kind == kLayerVertexFloat && !floats.empty()) floats.pop_back();
            else if (kind == kLayerSkeleton) {
                rig.reset();
                skeletonSkipped = true;
                notice = "opened without its rig (its skeleton is damaged): no joints, clips or skin weights";
            } else if (kind == kLayerClip && rig && !rig->clips.empty()) rig->clips.pop_back();
            else if (kind == kLayerSlots) slots.clear();
            else if (kind == kLayerParts) parts.clear();
            else if (kind == kLayerPartFrame) frames.clear();
            else if (kind == kLayerSockets) sockets.clear();
            else if (kind == kLayerRigControls && rig) {
                rig->controls.clear();
                rig->settings.clear();
            } else if (kind == kLayerPose && rig) rig->pose.clear();
            else if (kind == kLayerHold && rig) rig->hold.clear();
            else if (kind == kLayerFit && rig) for (Joint& j : rig->joints) j.fitted = false;
            else if (kind == kLayerBend && rig) for (Joint& j : rig->joints) j.bend = false;
            else if (kind == kLayerKeyed && rig && !rig->keyed.empty()) rig->keyed.pop_back();
            else if (kind == kLayerClipEdit && !clipEdits.empty()) clipEdits.pop_back();
            else if (kind == kLayerFed) fed = {};
        }
        r.n = bodyEnd;
        r.ok = true;
        r.at = layerEnd;
        if (failWhy && !notice.empty()) skipped.push_back(notice);
    }
    MeshOrigin origin;
    const uint8_t kind = r.U8();
    origin.shape = r.Text(r.U16());
    origin.settingsJson = r.Text(r.U32());
    if (!r.ok) return fail("a truncated .mmesh");
    if (kind > static_cast<uint8_t>(MeshOrigin::Kind::Edited)) return fail("a .mmesh with an unknown origin");
    origin.kind = static_cast<MeshOrigin::Kind>(kind);
    if (origin.kind == MeshOrigin::Kind::Primitive && origin.shape.empty()) return fail("a .mmesh primitive with no shape");
    m.SetOrigin(std::move(origin));
    if (fedOut) *fedOut = std::move(fed);
    if (rig) m.SetWornFrom(std::move(wornFrom));
    // A keyed clip's bake, made again from its keys (kLayerKeyed); a keyed
    // clip on a joint the file lacks keeps the rest.
    if (rig && !rig->keyed.empty()) {
        if (!m.WornFrom().empty()) rig->keyed.clear();
        else anim::RebakeKeyed(*rig);
    }
    // Each clip's edit over its source (kLayerClipEdit), checked as the ops
    // check it; one on no clip of the file, or one they could not have
    // made, is said and left off.
    if (rig && m.WornFrom().empty()) {
        for (auto& [name, e] : clipEdits) {
            auto at = std::find_if(rig->clips.begin(), rig->clips.end(), [&](const auto& c) { return c->name == name; });
            if (at == rig->clips.end() || !anim::ValidEdit(**at, *e)) {
                skipped.push_back("opened the clip \"" + name + "\" unedited (its edit does not fit it)");
                continue;
            }
            *at = anim::WithEdit(*rig, *at, std::shared_ptr<const ClipEdit>(std::move(e)));
        }
    }
    m.SetRig(std::move(rig));
    // A part points at a slot the mesh has.
    const size_t slotCount = slots.empty() ? 1 : slots.size();
    size_t movedParts = 0;
    for (MeshPart& p : parts) {
        if (p.slot < slotCount) continue;
        p.slot = 0;
        ++movedParts;
    }
    if (movedParts) skipped.push_back("moved " + std::to_string(movedParts) + (movedParts == 1 ? " part" : " parts") + " on a missing material slot to the first");
    if (!slots.empty()) m.SetSlots(std::move(slots));
    for (const PlacedFrame& f : frames) {
        auto it = std::find_if(parts.begin(), parts.end(), [&](const MeshPart& p) { return p.part == f.part; });
        if (it == parts.end()) {
            parts.push_back(MeshPart{});
            parts.back().part = f.part;
            it = parts.end() - 1;
        }
        it->placed = true;
        std::copy(f.origin, f.origin + 3, it->origin);
        std::copy(f.turn, f.turn + 3, it->turn);
        std::copy(f.size, f.size + 3, it->size);
    }
    m.SetParts(std::move(parts));
    m.SetSockets(std::move(sockets));
    m.SetNextIds(nextV, nextE, nextF);
    if (!m.Relink()) return fail("a .mmesh with broken topology");
    for (size_t i = 0; i * 2 < uvs.size(); ++i) m.SetLoopUV(static_cast<int32_t>(i), uvs[i * 2], uvs[i * 2 + 1]);
    corners.MoveInto(m);
    // Weights name a skeleton's joints: with none they go.
    if (skeletonSkipped) weights.clear();
    for (size_t i = 0; i < weights.size(); ++i) m.SetWeights(static_cast<int32_t>(i), weights[i]);
    std::sort(floats.begin(), floats.end(), [](const FloatLayer& a, const FloatLayer& b) { return a.name < b.name; });
    for (const FloatLayer& layer : floats) {
        for (size_t i = 0; i < layer.values.size(); ++i) m.SetFloat(layer.name, static_cast<int32_t>(i), layer.values[i]);
    }
    std::string reason;
    if (!m.Validate(&reason)) {
        if (why) *why = "a .mmesh with broken topology: " + reason;
        return false;
    }
    out = std::move(m);
    // Success: `why` holds only what was skipped, empty when nothing was.
    if (badUVs) skipped.push_back("set " + std::to_string(badUVs) + (badUVs == 1 ? " UV that was not a number" : " UVs that were not numbers") + " to 0, 0");
    if (badWeights) {
        std::string say = "mended the skin weights of " + std::to_string(badWeights) + (badWeights == 1 ? " vertex" : " vertices") + " (a weight that was not a number)";
        if (weightless) say += ", " + std::to_string(weightless) + " left with none";
        skipped.push_back(say);
    }
    if (newerKinds) skipped.push_back("made by a newer Magerie: some of it is not shown");
    std::string notice;
    for (const std::string& s : skipped) notice += (notice.empty() ? "" : "; ") + s;
    if (!notice.empty()) std::fprintf(stderr, "[mesh] a .mmesh opened with a gap: %s\n", notice.c_str());
    if (why) *why = notice;
    return true;
}

} // namespace magerie::mesh
