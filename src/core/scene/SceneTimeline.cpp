// The scene's timeline (S1-S3, docs/design/3d-scene-model.md): its clip
// blocks, its time and fps, the keys that set an object's position, size
// or shown state at a time, and the named events. Saved with the scene
// (Scene::PutTimeline in Scene.cpp, .mscene version 7).

#include "scene/SceneInternal.h"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

namespace magerie::scene {

uint32_t Scene::AddClipBlock(ClipBlock block) {
    const Object* o = Find(block.object);
    if (!o || o->kind != ObjectKind::Mesh || !(block.length > 0) || !std::isfinite(block.start) || !std::isfinite(block.speed)) return 0;
    block.id = _nextBlock++;
    block.blendIn = std::max(0.0, block.blendIn);
    _blocks.push_back(std::move(block));
    Pose();
    return _blocks.back().id;
}

bool Scene::RemoveClipBlock(uint32_t id) {
    auto it = std::find_if(_blocks.begin(), _blocks.end(), [&](const ClipBlock& b) { return b.id == id; });
    if (it == _blocks.end()) return false;
    const uint32_t object = it->object;
    _blocks.erase(it);
    // An object left with no block draws its mesh as it is again.
    if (std::none_of(_blocks.begin(), _blocks.end(), [&](const ClipBlock& b) { return b.object == object; })) {
        if (const Object* o = Find(object))
            for (uint32_t sid : o->sources) {
                auto si = _impl->sourceById.find(sid);
                if (si != _impl->sourceById.end()) _impl->posed.erase(si->second);
            }
        _impl->viewPose = 0;   // rebuild the surfaces from the meshes
        _impl->view.reset();
    }
    Pose();
    return true;
}

int Scene::RenameClip(uint32_t object, const std::string& from, const std::string& to) {
    int n = 0;
    for (ClipBlock& b : _blocks)
        if (b.object == object && b.clip == from) {
            b.clip = to;
            ++n;
        }
    if (n > 0) Pose();
    return n;
}

bool Scene::SetTime(double seconds) {
    if (!std::isfinite(seconds)) return false;
    _time = seconds;
    const bool keyed = ApplyKeys();
    // A fired effect that hangs from something lets go at its fire time:
    // its world is the time's, not only the revision's.
    if (std::any_of(_objects.begin(), _objects.end(), [](const Object& o) { return o.kind == ObjectKind::Effect && o.effect.fire >= 0 && o.parent != kNoObject; }))
        _impl->worldRevision = 0;
    return Pose() || keyed;
}

// The keyed value of an object's field at time t, as ApplyKeys reads it;
// false when the field has no keys.
namespace {

constexpr double kDeg = 3.14159265358979323846 / 180.0;

void QMul(const double a[4], const double b[4], double out[4]) {
    out[0] = a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1];
    out[1] = a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0];
    out[2] = a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3];
    out[3] = a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2];
}

} // namespace

void QuatOfDegrees(const float d[3], float q[4]) {
    const double qy[4] = {0, std::sin(d[1] * kDeg / 2), 0, std::cos(d[1] * kDeg / 2)};
    const double qx[4] = {std::sin(d[0] * kDeg / 2), 0, 0, std::cos(d[0] * kDeg / 2)};
    const double qz[4] = {0, 0, std::sin(d[2] * kDeg / 2), std::cos(d[2] * kDeg / 2)};
    double yx[4], r[4];
    QMul(qy, qx, yx);
    QMul(yx, qz, r);
    for (int i = 0; i < 4; ++i) q[i] = static_cast<float>(r[i]);
}

void DegreesOfQuat(const float q[4], float d[3]) {
    const double x = q[0], y = q[1], z = q[2], w = q[3];
    const double sx = std::clamp(2 * (w * x - y * z), -1.0, 1.0);
    d[0] = static_cast<float>(std::asin(sx) / kDeg);
    d[1] = static_cast<float>(std::atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y)) / kDeg);
    d[2] = static_cast<float>(std::atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z)) / kDeg);
}

bool KeyedAt(const std::vector<Key>& keys, uint32_t object, KeyField field, double t, float v[3]) {
    const Key* before = nullptr;
    const Key* after = nullptr;
    for (const Key& k : keys) {
        if (k.object != object || k.field != field) continue;
        if (k.time <= t) before = &k;
        else if (!after) after = &k;
    }
    if (!before && !after) return false;
    // Shown never eases: it holds the earlier key's until the next.
    if (!before || !after || before->ease == KeyEase::Hold || field == KeyField::Shown) {
        const Key* k = before ? before : after;
        std::copy(k->value, k->value + 3, v);
        return true;
    }
    double u = (t - before->time) / (after->time - before->time);
    if (before->ease == KeyEase::Smooth) u = u * u * (3 - 2 * u);
    for (int i = 0; i < 3; ++i) v[i] = static_cast<float>(before->value[i] + (after->value[i] - before->value[i]) * u);
    return true;
}

bool Scene::SetFps(double fps) {
    if (!(fps > 0) || !std::isfinite(fps)) return false;
    _fps = fps;
    return true;
}

bool Scene::SetKey(const Key& key) {
    if (!Find(key.object) || !std::isfinite(key.time)) return false;
    for (float v : key.value) if (!std::isfinite(v)) return false;
    auto same = std::find_if(_keys.begin(), _keys.end(), [&](const Key& k) {
        return k.object == key.object && k.field == key.field && std::fabs(k.time - key.time) < 1e-6;
    });
    if (same != _keys.end()) *same = key;
    else _keys.push_back(key);
    std::stable_sort(_keys.begin(), _keys.end(), [](const Key& a, const Key& b) { return a.time < b.time; });
    // A change even where the keyed values read as they did (a key where
    // it stands): a path read from the keys, an effect's, is new.
    if (!ApplyKeys()) Changed(false);
    return true;
}

bool Scene::RemoveKey(uint32_t object, KeyField field, double time) {
    auto it = std::find_if(_keys.begin(), _keys.end(), [&](const Key& k) {
        return k.object == object && k.field == field && std::fabs(k.time - time) < 1e-6;
    });
    if (it == _keys.end()) return false;
    _keys.erase(it);
    if (!ApplyKeys()) Changed(false);
    return true;
}

bool Scene::SetEvent(const std::string& name, double time) {
    if (name.empty() || !std::isfinite(time)) return false;
    auto it = std::find_if(_events.begin(), _events.end(), [&](const Event& e) { return e.name == name; });
    if (it != _events.end()) it->time = time;
    else _events.push_back({name, time});
    std::stable_sort(_events.begin(), _events.end(), [](const Event& a, const Event& b) { return a.time < b.time; });
    return true;
}

bool Scene::RemoveEvent(const std::string& name) {
    auto it = std::find_if(_events.begin(), _events.end(), [&](const Event& e) { return e.name == name; });
    if (it == _events.end()) return false;
    _events.erase(it);
    return true;
}

bool Scene::ApplyKeys() {
    if (_keys.empty()) return false;
    bool changed = false;
    // Keys come sorted by time; each (object, field) is read in one pass.
    for (Object& o : _objects) {
        for (uint8_t f = 0; f < kKeyFields; ++f) {
            const KeyField field = static_cast<KeyField>(f);
            float v[3];
            if (!KeyedAt(_keys, o.id, field, _time, v)) continue;
            if (field == KeyField::Position) {
                if (o.trs.t[0] != v[0] || o.trs.t[1] != v[1] || o.trs.t[2] != v[2]) {
                    std::copy(v, v + 3, o.trs.t);
                    changed = true;
                }
            } else if (field == KeyField::Size) {
                if (o.trs.s[0] != v[0] || o.trs.s[1] != v[0] || o.trs.s[2] != v[0]) {
                    o.trs.s[0] = o.trs.s[1] = o.trs.s[2] = v[0];
                    changed = true;
                }
            } else if (field == KeyField::Turn) {
                float q[4];
                QuatOfDegrees(v, q);
                if (!std::equal(q, q + 4, o.trs.q)) {
                    std::copy(q, q + 4, o.trs.q);
                    changed = true;
                }
            } else {
                const bool hidden = v[0] < 0.5f;
                if (o.hidden != hidden) {
                    o.hidden = hidden;
                    changed = true;
                }
            }
        }
    }
    if (changed) Changed(false);
    return changed;
}

} // namespace magerie::scene
