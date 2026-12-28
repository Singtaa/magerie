// A fired effect (the Fire block, Scene editing piece 5): held
// until its fire time, played once from it, and let go of its parent there.
// Letting go is read, not stored: from its fire time an effect's world is
// its parent's (and joint's) as it was at that time, worked out from the
// parents' keys and the body's blocks at that time, times its own place.
// Nothing here moves the scene's time or poses the bodies it draws.

#include "scene/SceneInternal.h"

#include "mesh/MeshData.h"
#include "mesh/MeshRig.h"
#include "mesh/anim/Pose.h"

#include <algorithm>
#include <cmath>
#include <vector>

namespace magerie::scene {

bool Scene::SetFire(uint32_t object, double seconds) {
    auto it = _impl->byId.find(object);
    if (it == _impl->byId.end() || !std::isfinite(seconds)) return false;
    Object& o = _objects[it->second];
    if (o.kind != ObjectKind::Effect) return false;
    const double fire = seconds < 0 ? -1 : seconds;
    if (o.effect.fire == fire) return false;
    o.effect.fire = fire;
    Changed(false);
    return true;
}

Trs TrsAt(const std::vector<Key>& keys, uint32_t object, const Trs& trs, double t) {
    Trs out = trs;
    float v[3];
    if (KeyedAt(keys, object, KeyField::Position, t, v)) std::copy(v, v + 3, out.t);
    if (KeyedAt(keys, object, KeyField::Size, t, v)) out.s[0] = out.s[1] = out.s[2] = v[0];
    if (KeyedAt(keys, object, KeyField::Turn, t, v)) QuatOfDegrees(v, out.q);
    return out;
}

bool Scene::JointAtTime(size_t index, const std::string& joint, double t, double out[12]) const {
    if (index >= _objects.size()) return false;
    const Object& o = _objects[index];
    if (o.kind != ObjectKind::Mesh) return false;
    if (std::none_of(_blocks.begin(), _blocks.end(), [&](const ClipBlock& b) { return b.object == o.id; })) return JointAt(index, joint, out);
    // The first part whose rig has the joint (a Character's parts share one),
    // posed by the blocks at t.
    for (uint32_t part : o.sources) {
        const Source* s = FindSource(part);
        const mesh::Rig* rig = s && s->mesh ? s->mesh->GetRig() : nullptr;
        const int32_t j = rig ? rig->JointIndex(joint) : -1;
        if (j < 0) continue;
        mesh::anim::ClipLayer layers[2];
        const size_t count = LayersAt(_blocks, o.id, *rig, t, layers);
        std::vector<double> joints;
        mesh::anim::PoseLayers(*rig, layers, count, joints);
        const size_t at = static_cast<size_t>(j) * 16;
        if (joints.size() < at + 16) return false;
        const size_t pick[12] = {0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14};
        for (size_t k = 0; k < 12; ++k) out[k] = joints[at + pick[k]];
        return true;
    }
    return false;
}

bool Scene::WorldAtTime(size_t index, double t, double out[12]) const {
    // Up the parents (an object's parent comes before it), then down.
    std::vector<size_t> chain;
    for (size_t at = index, guard = 0; guard < _objects.size(); ++guard) {
        chain.push_back(at);
        const Object& o = _objects[at];
        auto p = o.parent == kNoObject ? _impl->byId.end() : _impl->byId.find(o.parent);
        if (p == _impl->byId.end() || p->second >= at) break;
        at = p->second;
    }
    Affine world = Identity();
    for (size_t k = chain.size(); k-- > 0;) {
        const Object& o = _objects[chain[k]];
        if (k + 1 < chain.size() && !o.joint.empty()) {
            Affine joint;
            if (JointAtTime(chain[k + 1], o.joint, t, joint.data())) world = Then(world, joint);
        }
        world = Then(world, FromTrs(TrsAt(_keys, o.id, o.trs, t)));
    }
    std::copy(world.begin(), world.end(), out);
    return true;
}

bool Scene::ReleasedParent(size_t index, double out[12]) const {
    if (index >= _objects.size()) return false;
    const Object& o = _objects[index];
    if (o.kind != ObjectKind::Effect || o.effect.fire < 0 || _time < o.effect.fire || o.parent == kNoObject) return false;
    auto p = _impl->byId.find(o.parent);
    if (p == _impl->byId.end() || p->second >= index) return false;
    Affine parent;
    if (!WorldAtTime(p->second, o.effect.fire, parent.data())) return false;
    if (!o.joint.empty()) {
        Affine joint;
        if (JointAtTime(p->second, o.joint, o.effect.fire, joint.data())) parent = Then(parent, joint);
    }
    std::copy(parent.begin(), parent.end(), out);
    return true;
}

} // namespace magerie::scene
